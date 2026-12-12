const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Trust reverse proxy headers (Cloudflare, Render, Railway, Nginx, etc.)
app.set('trust proxy', true);
app.use(express.static(path.join(__dirname, 'public')));

// In-memory matchmaking state
const waitingQueue = []; // [{ socketId, gender, lookingFor, country, targetCountry }]
const activePairs = new Map(); // socketId -> { roomId, partnerId }

// Detect country from Cloudflare header or api.country.is
async function detectCountry(socket) {
  const headers = socket.handshake.headers;

  // 1. Zero-latency Cloudflare header if deployed behind Cloudflare
  if (headers['cf-ipcountry'] && headers['cf-ipcountry'] !== 'XX') {
    return headers['cf-ipcountry'].toUpperCase();
  }

  // 2. Extract client IP
  const rawIp =
    (headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    socket.handshake.address ||
    '';
  const cleanIp = rawIp.replace(/^::ffff:/, '');

  const isLocal =
    !cleanIp ||
    cleanIp === '127.0.0.1' ||
    cleanIp === '::1' ||
    cleanIp.startsWith('192.168.') ||
    cleanIp.startsWith('10.');

  // On localhost, query without an IP so api.country.is detects your public IP
  const endpoint = isLocal
    ? 'https://api.country.is/'
    : `https://api.country.is/${encodeURIComponent(cleanIp)}`;

  try {
    const res = await fetch(endpoint, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return 'UNKNOWN';
    const data = await res.json();
    return (data.country || 'UNKNOWN').toUpperCase();
  } catch {
    return 'UNKNOWN';
  }
}

function removeFromQueue(socketId) {
  const idx = waitingQueue.findIndex((u) => u.socketId === socketId);
  if (idx !== -1) waitingQueue.splice(idx, 1);
}

function isMutualMatch(userA, userB) {
  const aWantsBGender =
    userA.lookingFor === 'any' || userA.lookingFor === userB.gender;
  const bWantsAGender =
    userB.lookingFor === 'any' || userB.lookingFor === userA.gender;

  const aWantsBCountry =
    userA.targetCountry === 'ANY' || userA.targetCountry === userB.country;
  const bWantsACountry =
    userB.targetCountry === 'ANY' || userB.targetCountry === userA.country;

  return aWantsBGender && bWantsAGender && aWantsBCountry && bWantsACountry;
}

function endChat(socketId, notifyPartner = true) {
  const pair = activePairs.get(socketId);
  if (!pair) return;

  const { roomId, partnerId } = pair;
  activePairs.delete(socketId);
  activePairs.delete(partnerId);

  const userSocket = io.sockets.sockets.get(socketId);
  const partnerSocket = io.sockets.sockets.get(partnerId);

  if (userSocket) userSocket.leave(roomId);
  if (partnerSocket) {
    partnerSocket.leave(roomId);
    if (notifyPartner) {
      partnerSocket.emit('partner_disconnected');
    }
  }
}

function tryMatch(user) {
  const matchIdx = waitingQueue.findIndex(
    (candidate) =>
      candidate.socketId !== user.socketId && isMutualMatch(user, candidate)
  );

  if (matchIdx === -1) {
    waitingQueue.push(user);
    io.to(user.socketId).emit('waiting');
    return;
  }

  const partner = waitingQueue.splice(matchIdx, 1)[0];
  const roomId = `room_${user.socketId}_${partner.socketId}`;

  const userSocket = io.sockets.sockets.get(user.socketId);
  const partnerSocket = io.sockets.sockets.get(partner.socketId);

  // Guard against stale sockets
  if (!userSocket || !partnerSocket) {
    if (userSocket) tryMatch(user);
    if (partnerSocket) tryMatch(partner);
    return;
  }

  userSocket.join(roomId);
  partnerSocket.join(roomId);

  activePairs.set(user.socketId, { roomId, partnerId: partner.socketId });
  activePairs.set(partner.socketId, { roomId, partnerId: user.socketId });

  userSocket.emit('matched', {
    partnerGender: partner.gender,
    partnerCountry: partner.country,
  });

  partnerSocket.emit('matched', {
    partnerGender: user.gender,
    partnerCountry: user.country,
  });
}

function broadcastOnlineCount() {
  io.emit('online_count', io.engine.clientsCount);
}

io.on('connection', async (socket) => {
  broadcastOnlineCount();

  // Detect and lock country on the server side
  const country = await detectCountry(socket);
  socket.data.country = country;
  socket.emit('location_detected', { country });

  socket.on('find_match', ({ gender, lookingFor, targetCountry }) => {
    const validGenders = ['male', 'female'];
    const validTargets = ['any', 'male', 'female'];

    if (!validGenders.includes(gender) || !validTargets.includes(lookingFor)) {
      return socket.emit('error_msg', 'Please select valid gender options.');
    }

    // Clean up any existing session/queue entry
    endChat(socket.id, true);
    removeFromQueue(socket.id);

    const userEntry = {
      socketId: socket.id,
      gender,
      lookingFor,
      country: socket.data.country || 'UNKNOWN',
      targetCountry: (targetCountry || 'ANY').toUpperCase(),
    };

    tryMatch(userEntry);
  });

  socket.on('send_message', (text) => {
    const pair = activePairs.get(socket.id);
    if (!pair) return;

    const cleanText = String(text || '').trim().slice(0, 1000);
    if (!cleanText) return;

    socket.to(pair.roomId).emit('receive_message', {
      text: cleanText,
      timestamp: Date.now(),
    });
  });

  socket.on('typing', (isTyping) => {
    const pair = activePairs.get(socket.id);
    if (!pair) return;
    socket.to(pair.roomId).emit('partner_typing', Boolean(isTyping));
  });

  socket.on('leave_chat', () => {
    removeFromQueue(socket.id);
    endChat(socket.id, true);
  });

  socket.on('disconnect', () => {
    removeFromQueue(socket.id);
    endChat(socket.id, true);
    broadcastOnlineCount();
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
