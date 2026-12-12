const socket = io();

const setupView = document.getElementById('setupView');
const chatView = document.getElementById('chatView');
const locationBadge = document.getElementById('locationBadge');
const onlineBadge = document.getElementById('onlineBadge');
const targetCountrySelect = document.getElementById('targetCountry');
const startBtn = document.getElementById('startBtn');
const matchInfo = document.getElementById('matchInfo');
const messagesEl = document.getElementById('messages');
const typingIndicator = document.getElementById('typingIndicator');
const chatForm = document.getElementById('chatForm');
const messageInput = document.getElementById('messageInput');
const sendBtn = document.getElementById('sendBtn');
const nextBtn = document.getElementById('nextBtn');
const stopBtn = document.getElementById('stopBtn');

let myGender = 'male';
let lookingFor = 'any';
let myCountry = null;
let isConnectedToPartner = false;
let typingTimeout = null;

// Handle toggle buttons
function bindToggleGroup(groupId, onChange) {
  const group = document.getElementById(groupId);
  group.addEventListener('click', (e) => {
    const btn = e.target.closest('.toggle-btn');
    if (!btn) return;
    group.querySelectorAll('.toggle-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    onChange(btn.dataset.value);
  });
}

bindToggleGroup('myGenderGroup', (val) => (myGender = val));
bindToggleGroup('lookingForGroup', (val) => (lookingFor = val));

function addMessage(text, type) {
  const div = document.createElement('div');
  div.className = `msg ${type}`;
  div.textContent = text; // Safe against XSS
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function setChatEnabled(enabled) {
  isConnectedToPartner = enabled;
  messageInput.disabled = !enabled;
  sendBtn.disabled = !enabled;
  if (enabled) messageInput.focus();
}

function startSearch() {
  messagesEl.innerHTML = '';
  typingIndicator.classList.add('hidden');
  setChatEnabled(false);

  setupView.classList.add('hidden');
  chatView.classList.remove('hidden');

  matchInfo.textContent = 'Searching for a match...';
  addMessage('Looking for someone matching your filters...', 'system');

  socket.emit('find_match', {
    gender: myGender,
    lookingFor,
    targetCountry: targetCountrySelect.value,
  });
}

// Button handlers
startBtn.addEventListener('click', startSearch);

nextBtn.addEventListener('click', () => {
  socket.emit('leave_chat');
  startSearch();
});

stopBtn.addEventListener('click', () => {
  socket.emit('leave_chat');
  setChatEnabled(false);
  chatView.classList.add('hidden');
  setupView.classList.remove('hidden');
});

chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!isConnectedToPartner) return;

  const text = messageInput.value.trim();
  if (!text) return;

  addMessage(text, 'me');
  socket.emit('send_message', text);
  socket.emit('typing', false);
  messageInput.value = '';
});

messageInput.addEventListener('input', () => {
  if (!isConnectedToPartner) return;
  socket.emit('typing', true);
  clearTimeout(typingTimeout);
  typingTimeout = setTimeout(() => socket.emit('typing', false), 1200);
});

// Socket.IO events
socket.on('online_count', (count) => {
  onlineBadge.textContent = `${count} online`;
});

socket.on('location_detected', ({ country }) => {
  myCountry = country;
  locationBadge.textContent = `Your Country: ${country}`;
  startBtn.disabled = false;
  startBtn.textContent = 'Start Chatting';
});

socket.on('matched', ({ partnerGender, partnerCountry }) => {
  messagesEl.innerHTML = '';
  const genderLabel = partnerGender.charAt(0).toUpperCase() + partnerGender.slice(1);
  matchInfo.textContent = `Matched with: ${genderLabel} • ${partnerCountry}`;
  addMessage(`Connected with a ${genderLabel} from ${partnerCountry}. Say hi!`, 'system');
  setChatEnabled(true);
});

socket.on('receive_message', ({ text }) => {
  typingIndicator.classList.add('hidden');
  addMessage(text, 'stranger');
});

socket.on('partner_typing', (isTyping) => {
  typingIndicator.classList.toggle('hidden', !isTyping);
});

socket.on('partner_disconnected', () => {
  setChatEnabled(false);
  typingIndicator.classList.add('hidden');
  matchInfo.textContent = 'Stranger disconnected';
  addMessage('Stranger has left the chat. Click "Next" to find someone new.', 'system');
});

socket.on('error_msg', (msg) => {
  alert(msg);
});
