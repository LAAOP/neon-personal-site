import { createPublishContext } from './state.js';
import { createPublishRenderer } from './render.js';
import { createPublishApi } from './api.js';
import { createPublishEvents } from './events.js';

/**
 * 站长「发布造物 / 编辑作品」三步式宽抽屉控制器
 */
export function createWorksPublishDrawer(deps = {}) {
  const ctx = createPublishContext(deps);
  const render = createPublishRenderer(ctx);
  const actions = createPublishApi(ctx, render);
  const controller = createPublishEvents(ctx, render, actions);

  ctx.bindRenderer(render);
  render.bindActions(actions);
  actions.bindClose(controller.close);

  return controller;
}
