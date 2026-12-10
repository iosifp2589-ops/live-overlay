// TikTok LIVE overlay server
// Listens to your live (gifts, likes, joins, follows, comments) and pushes events to overlay.html

const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');
const lib = require('tiktok-live-connector');

// Works with both old and new versions of the library
const Connection = lib.TikTokLiveConnection || lib.WebcastPushConnection;

const USERNAME = (process.env.TIKTOK_USERNAME || '').replace('@', '').trim();
const PORT = process.env.PORT || 3000;
const LIKE_STEP = parseInt(process.env.LIKE_GOAL || '500', 10); // likes per goal

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use('/music', express.static(path.join(__dirname, 'music')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'overlay.html')));
app.get('/health', (req, res) => res.send('ok'));

// List of music files in the /music folder
app.get('/api/tracks', (req, res) => {
  const dir = path.join(__dirname, 'music');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /\.(mp3|ogg|wav|m4a)$/i.test(f));
  } catch (e) {}
  res.json(files.map((f) => ({ name: f.replace(/\.[^.]+$/, ''), url: '/music/' + encodeURIComponent(f) })));
});

// ---------- State ----------
const gifters = {}; // uniqueId -> { name, pic, diamonds }
let totalLikes = 0;
let goal = LIKE_STEP;

function topGifters() {
  return Object.values(gifters)
    .sort((a, b) => b.diamonds - a.diamonds)
    .slice(0, 5);
}

// Different library versions use different field names, so normalise them
function getUser(d) {
  const u = d.user || d;
  let pic = d.profilePictureUrl || u.profilePictureUrl || '';
  if (!pic && u.profilePicture) {
    const x = u.profilePicture.url || u.profilePicture.urls || '';
    pic = Array.isArray(x) ? x[0] : x;
  }
  return {
    id: u.uniqueId || d.uniqueId || u.userId || d.userId || 'viewer',
    name: u.nickname || d.nickname || u.uniqueId || d.uniqueId || 'Viewer',
    pic: pic || '',
  };
}

function emitLikes() {
  io.emit('likes', { total: totalLikes, goal });
}

function handleGift(d) {
  // Streakable gifts (giftType 1) fire many times; count only when the streak ends
  if (d.giftType === 1 && d.repeatEnd === false) return;
  const u = getUser(d);
  const count = d.repeatCount || 1;
  const diamonds = (d.diamondCount || 0) * count;
  if (!gifters[u.id]) gifters[u.id] = { name: u.name, pic: u.pic, diamonds: 0 };
  gifters[u.id].diamonds += diamonds;
  if (u.pic) gifters[u.id].pic = u.pic;
  io.emit('gift', {
    name: u.name,
    pic: u.pic,
    gift: d.giftName || 'a gift',
    count,
    giftPic: d.giftPictureUrl || '',
  });
  io.emit('leaderboard', topGifters());
}

function handleLike(d) {
  const u = getUser(d);
  const n = d.likeCount || 1;
  totalLikes += n;
  io.emit('like', { name: u.name, pic: u.pic, count: n });
  if (totalLikes >= goal) {
    io.emit('goal', { goal });
    while (goal <= totalLikes) goal += LIKE_STEP;
  }
  emitLikes();
}

// ---------- TikTok connection ----------
function connectToTikTok() {
  const conn = new Connection(USERNAME, {});

  const retry = (why) => {
    console.log('Disconnected (' + why + '). Retrying in 15s...');
    setTimeout(connectToTikTok, 15000);
  };

  conn
    .connect()
    .then((state) => {
      console.log('Connected to live of @' + USERNAME + (state && state.roomId ? ' (room ' + state.roomId + ')' : ''));
    })
    .catch((err) => retry(err && err.message ? err.message : 'connect failed'));

  conn.on('gift', handleGift);
  conn.on('like', handleLike);
  conn.on('member', (d) => {
    const u = getUser(d);
    io.emit('join', { name: u.name, pic: u.pic });
  });
  conn.on('follow', (d) => {
    const u = getUser(d);
    io.emit('follow', { name: u.name, pic: u.pic });
  });
  conn.on('chat', (d) => {
    const u = getUser(d);
    io.emit('chat', { name: u.name, pic: u.pic, text: d.comment || '' });
  });
  conn.on('streamEnd', () => console.log('Live ended.'));
  conn.on('disconnected', () => retry('connection closed'));
  conn.on('error', (e) => console.log('Library error:', e && e.message ? e.message : e));
}

// ---------- Demo mode (no TikTok username set): fake events so you can test the look ----------
function startDemo() {
  console.log('No TIKTOK_USERNAME set: running DEMO mode with fake events.');
  const names = ['Amina', 'Leo', 'Sofia', 'Marcus', 'Yuki', 'Daniel', 'Priya', 'Tom'];
  const gifts = ['Rose', 'Heart', 'Finger Heart', 'Galaxy', 'Lion'];
  const diamonds = [1, 5, 5, 1000, 29999];
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  setInterval(() => {
    const n = pick(names);
    const gi = Math.floor(Math.random() * gifts.length);
    handleGift({ uniqueId: n.toLowerCase(), nickname: n, giftName: gifts[gi], diamondCount: diamonds[gi], repeatCount: 1 });
  }, 7000);
  setInterval(() => {
    const n = pick(names);
    handleLike({ uniqueId: n.toLowerCase(), nickname: n, likeCount: 20 + Math.floor(Math.random() * 60) });
  }, 1500);
  setInterval(() => {
    const n = pick(names);
    io.emit('join', { name: n, pic: '' });
  }, 11000);
}

io.on('connection', (socket) => {
  socket.emit('leaderboard', topGifters());
  socket.emit('likes', { total: totalLikes, goal });
});

server.listen(PORT, () => {
  console.log('Overlay running on port ' + PORT);
  if (USERNAME) connectToTikTok();
  else startDemo();
});
