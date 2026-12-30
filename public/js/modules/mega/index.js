/**
 * MEGASTRUCTURE // 巨构实验室模块对外统一出口
 */

import {
  bindMegaLobbyEvents,
  closeMegaStage,
  leaveMegaModule,
  openMegaScene,
  renderMegaLobby,
} from './ui.js';

export function initMega() {
  bindMegaLobbyEvents();
}

export async function loadMega(_user, options = {}) {
  await renderMegaLobby({
    deepLinkSceneId: options.deepLinkSceneId || null,
  });
}

export function leaveMega() {
  leaveMegaModule();
}

export { openMegaScene, closeMegaStage };
