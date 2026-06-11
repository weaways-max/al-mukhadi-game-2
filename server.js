const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" }
});

app.use(express.static(path.join(__dirname, './')));

// تخزين بيانات الغرف أونلاين
const rooms = {};

io.on('connection', (socket) => {
  console.log('لاعب متصل:', socket.id);

  // 1. إنشاء غرفة جديدة
  socket.on('createRoom', ({ playerName, library }) => {
    let roomCode;
    do {
      roomCode = Math.floor(100000 + Math.random() * 900000).toString();
    } while (rooms[roomCode]);

    rooms[roomCode] = {
      code: roomCode,
      creator: socket.id,
      library: library, // المكتبة المرسلة من منشئ الغرفة
      players: [{ id: socket.id, name: playerName, score: 0, currentRoundScore: 0, answered: false, answer: '', voted: false, vote: '' }],
      status: 'waiting', // waiting, playing, discussing, voting, results
      imposterIdx: -1,
      currentCategory: '',
      questionNormal: '',
      questionImposter: ''
    };

    socket.join(roomCode);
    socket.roomCode = roomCode;
    socket.playerName = playerName;

    socket.emit('roomCreated', { roomCode, players: rooms[roomCode].players });
  });

  // 2. الانضمام لغرفة موجودة
  socket.on('joinRoom', ({ roomCode, playerName }) => {
    const room = rooms[roomCode];
    if (!room) {
      return socket.emit('errorMsg', 'عذراً، الغرفة غير موجودة!');
    }
    if (room.status !== 'waiting') {
      return socket.emit('errorMsg', 'اللعبة بدأت بالفعل في هذه الغرفة!');
    }
    if (room.players.some(p => p.name === playerName)) {
      return socket.emit('errorMsg', 'هذا الاسم مستخدم بالفعل في الغرفة!');
    }

    room.players.push({
      id: socket.id,
      name: playerName,
      score: 0,
      currentRoundScore: 0,
      answered: false,
      answer: '',
      voted: false,
      vote: ''
    });

    socket.join(roomCode);
    socket.roomCode = roomCode;
    socket.playerName = playerName;

    io.to(roomCode).emit('roomUpdated', { players: room.players });
  });

  // 3. بدء الجولة (من قبل منشئ الغرفة)
  socket.on('startOnlineGame', () => {
    const roomCode = socket.roomCode;
    const room = rooms[roomCode];
    if (!room || room.creator !== socket.id) return;

    if (room.players.length < 4) {
      return socket.emit('errorMsg', 'يجب أن يكون عدد اللاعبين 4 أو أكثر لبدء اللعبة!');
    }

    startOnlineRound(roomCode);
  });

  // 4. إرسال إجابة اللاعب
  socket.on('submitAnswer', (answer) => {
    const roomCode = socket.roomCode;
    const room = rooms[roomCode];
    if (!room) return;

    const player = room.players.find(p => p.id === socket.id);
    if (player) {
      player.answer = answer;
      player.answered = true;
    }

    // التحقق هل أجاب الجميع؟
    if (room.players.every(p => p.answered)) {
      room.status = 'discussing';
      io.to(roomCode).emit('startDiscussion', {
        players: room.players,
        questionNormal: room.questionNormal,
        questionImposter: room.questionImposter,
        category: room.currentCategory
      });
    } else {
      io.to(roomCode).emit('roomUpdated', { players: room.players });
    }
  });

  // 5. الانتقال للتصويت (من قبل منشئ الغرفة)
  socket.on('triggerVotingScreen', () => {
    const roomCode = socket.roomCode;
    const room = rooms[roomCode];
    if (!room || room.creator !== socket.id) return;

    room.status = 'voting';
    io.to(roomCode).emit('openVoting');
  });

  // 6. استقبال الأصوات
  socket.on('submitVote', (votedTargetName) => {
    const roomCode = socket.roomCode;
    const room = rooms[roomCode];
    if (!room) return;

    const player = room.players.find(p => p.id === socket.id);
    if (player) {
      player.vote = votedTargetName;
      player.voted = true;
    }

    // التحقق هل صوّت الجميع؟
    if (room.players.every(p => p.voted)) {
      calcOnlineResults(roomCode);
    } else {
      io.to(roomCode).emit('voteProgress', { players: room.players });
    }
  });

  // 7. جولة جديدة بنفس النقاط المتراكمة
  socket.on('nextOnlineRound', () => {
    const roomCode = socket.roomCode;
    const room = rooms[roomCode];
    if (!room || room.creator !== socket.id) return;

    // تصفير بيانات الجولة فقط مع الاحتفاظ بالمجموع الإجمالي للمجموع (score)
    room.players.forEach(p => {
      p.answered = false;
      p.answer = '';
      p.voted = false;
      p.vote = '';
      p.currentRoundScore = 0;
    });

    startOnlineRound(roomCode);
  });

  // 8. لعبة جديدة (تصفير كل شيء)
  socket.on('resetOnlineGame', () => {
    const roomCode = socket.roomCode;
    const room = rooms[roomCode];
    if (!room || room.creator !== socket.id) return;

    room.players.forEach(p => {
      p.score = 0;
      p.currentRoundScore = 0;
      p.answered = false;
      p.answer = '';
      p.voted = false;
      p.vote = '';
    });
    room.status = 'waiting';

    io.to(roomCode).emit('gameResetByCreator', { players: room.players });
  });

  // عند قطع الاتصال
  socket.on('disconnect', () => {
    const roomCode = socket.roomCode;
    const room = rooms[roomCode];
    if (room) {
      room.players = room.players.filter(p => p.id !== socket.id);
      if (room.players.length === 0) {
        delete rooms[roomCode];
      } else {
        if (room.creator === socket.id) {
          room.creator = room.players[0].id; // نقل الصلاحية للاعب التالي إذا خرج المنشئ
        }
        io.to(roomCode).emit('roomUpdated', { players: room.players });
      }
    }
    console.log('لاعب غادر الاتصال:', socket.id);
  });
});

// دالة مساعدة لاختيار الأسئلة وتوزيع الأدوار وبدء الجولة
function startOnlineRound(roomCode) {
  const room = rooms[roomCode];
  const validCategories = room.library.filter(c => c.questions.length >= 2);

  if (validCategories.length === 0) {
    return io.to(room.creator).emit('errorMsg', 'المكتبة لا تحتوي على فئة بها سؤالين على الأقل لضمان التوزيع العادل!');
  }

  const n = room.players.length;
  room.imposterIdx = Math.floor(Math.random() * n);
  const imposterPlayer = room.players[room.imposterIdx];

  const chosenCat = validCategories[Math.floor(Math.random() * validCategories.length)];
  room.currentCategory = chosenCat.category;

  const shuffledQuestions = shuffle([...chosenCat.questions]);
  room.questionNormal = shuffledQuestions[0];
  room.questionImposter = shuffledQuestions[1];
  room.status = 'playing';

  // إرسال السؤال السري المخصص لكل لاعب بشكل منفصل وخاص بـ Socket الخاص به
  room.players.forEach((p, idx) => {
    const isImposter = (idx === room.imposterIdx);
    const secretQuestion = isImposter ? room.questionImposter : room.questionNormal;
    io.to(p.id).emit('receiveSecretQuestion', {
      category: room.currentCategory,
      question: secretQuestion,
      isCreator: p.id === room.creator
    });
  });

  // إشعار عام للجميع بتحديث حالة الغرفة
  io.to(roomCode).emit('roundStarted', { imposterNameHidden: '🤫' });
}

// دالة حساب نتائج الجولة أونلاين بناءً على شروطك المحددة بدقة
function calcOnlineResults(roomCode) {
  const room = rooms[roomCode];
  const n = room.players.length;
  const imposterPlayer = room.players[room.imposterIdx];
  const imposterName = imposterPlayer.name;

  // حساب عدد المصوتين بشكل صحيح ضد الإمبوستر (من غير الإمبوستر نفسه)
  let V = 0;
  room.players.forEach(p => {
    if (p.name !== imposterName && p.vote === imposterName) V++;
  });

  const success = V >= (n / 2);

  room.players.forEach(p => {
    if (success) {
      if (p.name === imposterName) {
        p.currentRoundScore = 0;
      } else if (p.vote === imposterName) {
        p.currentRoundScore = V;
      } else {
        p.currentRoundScore = 1;
      }
    } else {
      if (p.name === imposterName) {
        const incorrectVotes = (n - 1) - V;
        p.currentRoundScore = incorrectVotes;
      } else {
        p.currentRoundScore = 0;
      }
    }
    // إضافة نقاط الجولة الحالية إلى المجموع الكلي التراكمي للغرفة
    p.score += p.currentRoundScore;
  });

  room.status = 'results';
  io.to(roomCode).emit('onlineResults', {
    players: room.players,
    imposterName: imposterName,
    success: success,
    correctVotesCount: V
  });
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});