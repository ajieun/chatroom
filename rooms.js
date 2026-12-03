'use strict';

// 聊天室目录：8 个兴趣分类，共 50 个房间。
// id 用于 Socket.IO 房间名与前端路由状态；name 只用于展示。
const CATEGORIES = [
  { id: 'chill', name: '轻松闲聊', emoji: '🌿' },
  { id: 'music', name: '音乐', emoji: '🎧' },
  { id: 'screen', name: '影视剧集', emoji: '🎬' },
  { id: 'games', name: '游戏开黑', emoji: '🎮' },
  { id: 'words', name: '读书写作', emoji: '📖' },
  { id: 'life', name: '生活方式', emoji: '☕' },
  { id: 'study', name: '学习职场', emoji: '💡' },
  { id: 'heart', name: '情感树洞', emoji: '💗' }
];

const ROOMS = [
  { id: 'hello', name: '随缘交友', desc: '第一次来先打个招呼', emoji: '👋', category: 'chill' },
  { id: 'today', name: '今天发生了什么', desc: '分享此刻的小事', emoji: '☀️', category: 'chill' },
  { id: 'night', name: '深夜唠嗑', desc: '睡不着的人都在这儿', emoji: '🌙', category: 'chill' },
  { id: 'work', name: '上班摸鱼', desc: '工作日的小喘息', emoji: '🐟', category: 'chill' },
  { id: 'weekend', name: '周末去哪儿', desc: '计划和约伴', emoji: '🧺', category: 'chill' },
  { id: 'newbie', name: '新朋友报到', desc: '初次见面请多关照', emoji: '🎈', category: 'chill' },

  { id: 'playlist', name: '歌单交换', desc: '互相安利最近的循环', emoji: '🎵', category: 'music' },
  { id: 'oldies', name: '老歌怀旧', desc: '那些年的单曲循环', emoji: '📻', category: 'music' },
  { id: 'indie', name: '独立音乐', desc: '小众乐队与现场', emoji: '🎸', category: 'music' },
  { id: 'jpop', name: '日韩音乐', desc: '追团与 OST', emoji: '🎤', category: 'music' },
  { id: 'rock', name: '摇滚现场', desc: 'Live 与乐器', emoji: '🥁', category: 'music' },
  { id: 'classical', name: '古典纯音乐', desc: '钢琴与交响', emoji: '🎻', category: 'music' },

  { id: 'movie', name: '电影推荐', desc: '最近看了什么', emoji: '🎬', category: 'screen' },
  { id: 'series', name: '追剧联盟', desc: '一起等更新', emoji: '📺', category: 'screen' },
  { id: 'anime', name: '动漫同好', desc: '番剧与漫画', emoji: '🌸', category: 'screen' },
  { id: 'doc', name: '纪录片', desc: '真实世界的故事', emoji: '🎥', category: 'screen' },
  { id: 'variety', name: '综艺闲聊', desc: '笑点与名场面', emoji: '😂', category: 'screen' },
  { id: 'spoilfree', name: '无剧透讨论', desc: '只聊感受不剧透', emoji: '🤫', category: 'screen' },

  { id: 'moba', name: 'MOBA 开黑', desc: '组队上分', emoji: '🛡️', category: 'games' },
  { id: 'fps', name: 'FPS 小队', desc: '枪法与配合', emoji: '🎯', category: 'games' },
  { id: 'single', name: '单机游戏', desc: '剧情与通关心得', emoji: '🕹️', category: 'games' },
  { id: 'console', name: '主机玩家', desc: '客厅里的快乐', emoji: '🎮', category: 'games' },
  { id: 'board', name: '桌游跑团', desc: '线下与线上', emoji: '🎲', category: 'games' },
  { id: 'indiegame', name: '独立游戏', desc: '小而美的作品', emoji: '🧩', category: 'games' },
  { id: 'mobile', name: '手游日常', desc: '抽卡与日常', emoji: '📱', category: 'games' },

  { id: 'reading', name: '最近在读', desc: '书单与读后感', emoji: '📚', category: 'words' },
  { id: 'poetry', name: '诗歌', desc: '读诗与写诗', emoji: '✒️', category: 'words' },
  { id: 'essay', name: '随笔写作', desc: '记录与表达', emoji: '📝', category: 'words' },
  { id: 'scifi', name: '科幻迷', desc: '想象力的边界', emoji: '🚀', category: 'words' },
  { id: 'history', name: '历史人文', desc: '过去与现在', emoji: '🏛️', category: 'words' },
  { id: 'philosophy', name: '哲学漫谈', desc: '追问为什么', emoji: '🧠', category: 'words' },

  { id: 'food', name: '美食探店', desc: '好吃的都在这儿', emoji: '🍜', category: 'life' },
  { id: 'coffee', name: '咖啡与茶', desc: '一杯慢慢聊', emoji: '☕', category: 'life' },
  { id: 'fitness', name: '健身打卡', desc: '一起坚持', emoji: '💪', category: 'life' },
  { id: 'travel', name: '旅行见闻', desc: '路上的故事', emoji: '🧳', category: 'life' },
  { id: 'pets', name: '毛孩子', desc: '猫狗与仓鼠', emoji: '🐾', category: 'life' },
  { id: 'craft', name: '手作 DIY', desc: '动手做点东西', emoji: '🧶', category: 'life' },
  { id: 'photo', name: '摄影', desc: '光线与构图', emoji: '📷', category: 'life' },

  { id: 'study', name: '自习搭子', desc: '一起专注', emoji: '📖', category: 'study' },
  { id: 'english', name: '英语角', desc: '练口语', emoji: '📗', category: 'study' },
  { id: 'code', name: '程序员', desc: '代码与技术栈', emoji: '💻', category: 'study' },
  { id: 'design', name: '设计', desc: '界面与审美', emoji: '🎨', category: 'study' },
  { id: 'career', name: '职场交流', desc: '工作与选择', emoji: '💼', category: 'study' },
  { id: 'startup', name: '创业想法', desc: '点子与落地', emoji: '🌱', category: 'study' },

  { id: 'heart', name: '心情树洞', desc: '想说的话放这里', emoji: '💗', category: 'heart' },
  { id: 'love', name: '恋爱话题', desc: '心动与相处', emoji: '💌', category: 'heart' },
  { id: 'friend', name: '交友困惑', desc: '怎么认识新朋友', emoji: '🫂', category: 'heart' },
  { id: 'family', name: '家庭关系', desc: '家人之间的课题', emoji: '🏠', category: 'heart' },
  { id: 'growth', name: '自我成长', desc: '成为更好的自己', emoji: '🌟', category: 'heart' },
  { id: 'comfort', name: '互相鼓励', desc: '今天也辛苦了', emoji: '☁️', category: 'heart' }
];

const DEFAULT_ROOM_ID = 'hello';
const ROOM_IDS = new Set(ROOMS.map(room => room.id));
const ROOM_BY_ID = new Map(ROOMS.map(room => [room.id, room]));

function findRoom(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (ROOM_BY_ID.has(key)) return ROOM_BY_ID.get(key);
  return ROOMS.find(room => room.name === key) || null;
}

module.exports = { CATEGORIES, ROOMS, DEFAULT_ROOM_ID, ROOM_IDS, findRoom };