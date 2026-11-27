/**
 * core/store.js — 全局状态与配置。state 是可变对象；config 的整体替换必须走 setConfig()。
 */
export const api = window.biliAPI;

// ---------------------------------------------------------------------------
// 全局状态
// ---------------------------------------------------------------------------
export const config = { hasSession: false, coverSource: 'auto', audioQuality: 'max', lyricSource: 'auto' };

export const state = {
  queue: [],        // 播放队列：track 数组
  index: -1,        // 当前播放索引
  mode: 'platform', // 搜索模式：platform（平台→B站两级）| bili（B站直搜）
  songs: [],        // 一级：平台歌曲
  song: null,       // 二级：当前选中的平台歌曲
  videos: [],       // 二级：B 站音源
  keyword: '',
  results: [],      // B站直搜结果
  view: 'search',
  lyricEngine: null,
  lyricTimer: null,
  matchToken: 0,    // 匹配竞态控制：切歌后旧匹配结果作废
  musicOnly: true,  // 搜索仅音乐相关（相关性过滤开关）
};

/** 导航栏的光标位置。导航点击（router）和键盘（keyboard）都会改它，所以放在可变对象里而不是导出一个 let */
export const ui = { navIdx: 0 };

/** 整体替换 config。保留对象身份，其它模块手里的引用不变；跨模块不能给导入的绑定赋值，所以不能写 config = … */
export function setConfig(next) {
  for (const k of Object.keys(config)) delete config[k];
  Object.assign(config, next || {});
}
