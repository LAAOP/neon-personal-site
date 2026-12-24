import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// 隔离测试数据库：绝对路径落在项目 data/ 下，绝不触碰 data/site.db
const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const TMP_DB = path.join(
  ROOT_DIR,
  'data',
  `test-todos-sparks-undo-${process.pid}-${Date.now()}.db`
);

let hasNodeSqlite = false;
try {
  await import('node:sqlite');
  hasNodeSqlite = true;
} catch {
  hasNodeSqlite = false;
}

test(
  'Todos / Sparks / Undo / Health E2E: CRUD、随机漫步、双向联动、软删除撤销、跨用户隔离与健康态脱敏',
  { skip: !hasNodeSqlite },
  async (t) => {
    // 必须在导入任何 src/ 模块之前设置，config.dbPath 在模块加载时即固定
    process.env.DB_PATH = TMP_DB;
    process.env.SESSION_SECRET = 'test-todos-sparks-secret-0123456789abcdef';
    process.env.ADMIN_USER = 'undo_admin';
    process.env.ADMIN_PASSWORD = 'undo-admin-pass-123';

    const { default: express } = await import('express');
    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb } = await import('../src/db/index.js');
    const { attachUser } = await import('../src/middleware/auth.js');
    const { default: authRoutes } = await import('../src/routes/auth.js');
    const { default: healthRoutes } = await import('../src/routes/health.js');
    const { default: todosRoutes } = await import('../src/routes/todos.js');
    const { default: sparksRoutes } = await import('../src/routes/sparks.js');

    initDatabase();
    const app = express();
    app.use(express.json({ limit: '8mb' }));
    app.use(attachUser);
    app.use('/api', healthRoutes);
    app.use('/api/auth', authRoutes);
    app.use('/api/todos', todosRoutes);
    app.use('/api/sparks', sparksRoutes);

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    const req = async (method, endpoint, { cookie, body } = {}) => {
      const headers = {};
      if (cookie) headers.Cookie = cookie;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(`${base}${endpoint}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return {
        status: res.status,
        setCookie: res.headers.get('set-cookie') || '',
        data: await res.json(),
      };
    };
    const cookieOf = (setCookie) => setCookie.split(';')[0];

    let cookieA;
    let cookieB;
    let todoA;
    let sparkA;
    let linkedTodo;
    let updatedSparkContent;

    try {
      // 两个独立普通用户，供后续权限隔离验证
      const regA = await req('POST', '/api/auth/register', {
        body: { username: 'todo_owner_a', nickname: '用户A', password: 'todo-pass-123' },
      });
      assert.equal(regA.status, 201);
      cookieA = cookieOf(regA.setCookie);

      const regB = await req('POST', '/api/auth/register', {
        body: { username: 'todo_owner_b', nickname: '用户B', password: 'todo-pass-123' },
      });
      assert.equal(regB.status, 201);
      cookieB = cookieOf(regB.setCookie);

      await t.test('1. 待办 CRUD：创建、查询筛选、更新状态/优先级/子任务、软删除后从列表消失', async () => {
        const created = await req('POST', '/api/todos', {
          cookie: cookieA,
          body: {
            title: '完成季度复盘报告',
            note: '包含指标与行动项',
            priority: 'high',
            category: '工作',
            subtasks: [
              { id: 'st-1', title: '汇总指标', done: false },
              { id: 'st-2', title: '整理行动项', done: false },
            ],
          },
        });
        assert.equal(created.status, 201);
        todoA = created.data.todo;
        assert.equal(todoA.title, '完成季度复盘报告');
        assert.equal(todoA.priority, 'high');
        assert.equal(todoA.status, 'todo');
        assert.equal(todoA.completed, 0);
        assert.equal(todoA.pomodoros, 0);
        assert.equal(todoA.subtasks.length, 2);
        assert.equal(todoA.subtasks[0].title, '汇总指标');
        assert.equal(todoA.subtasks[0].done, false);

        const all = await req('GET', '/api/todos', { cookie: cookieA });
        assert.equal(all.status, 200);
        assert.ok(all.data.todos.some((item) => item.id === todoA.id));
        assert.equal(all.data.summary.total, 1);

        const filtered = await req(
          'GET',
          `/api/todos?list=active&category=${encodeURIComponent('工作')}&q=${encodeURIComponent('复盘')}`,
          { cookie: cookieA }
        );
        assert.equal(filtered.status, 200);
        assert.equal(filtered.data.todos.length, 1);
        assert.equal(filtered.data.todos[0].id, todoA.id);

        const doneFilter = await req('GET', '/api/todos?list=done', { cookie: cookieA });
        assert.equal(doneFilter.data.todos.length, 0);
        const missCategory = await req(
          'GET',
          `/api/todos?category=${encodeURIComponent('生活')}`,
          { cookie: cookieA }
        );
        assert.equal(missCategory.data.todos.length, 0);

        const updated = await req('PUT', `/api/todos/${todoA.id}`, {
          cookie: cookieA,
          body: {
            status: 'doing',
            priority: 'critical',
            subtasks: [
              { id: 'st-1', title: '汇总指标', done: true },
              { id: 'st-3', title: '复核结论', done: false },
            ],
            incrementPomodoro: true,
          },
        });
        assert.equal(updated.status, 200);
        assert.equal(updated.data.todo.status, 'doing');
        assert.equal(updated.data.todo.priority, 'critical');
        assert.equal(updated.data.todo.completed, 0);
        assert.equal(updated.data.todo.pomodoros, 1);
        assert.equal(updated.data.todo.subtasks.length, 2);
        assert.equal(updated.data.todo.subtasks[0].done, true);
        assert.equal(updated.data.todo.subtasks[1].title, '复核结论');

        const doneRes = await req('PUT', `/api/todos/${todoA.id}`, {
          cookie: cookieA,
          body: { status: 'done' },
        });
        assert.equal(doneRes.status, 200);
        assert.equal(doneRes.data.todo.status, 'done');
        assert.equal(doneRes.data.todo.completed, 1);

        const doneList = await req('GET', '/api/todos?list=done', { cookie: cookieA });
        assert.equal(doneList.data.todos.length, 1);
        assert.equal(doneList.data.summary.done, 1);
        assert.equal(doneList.data.summary.totalPomodoros, 1);
        assert.equal(doneList.data.summary.focusMinutes, 25);
        assert.equal(
          (await req('GET', '/api/todos?list=active', { cookie: cookieA })).data.todos.length,
          0
        );

        const del = await req('DELETE', `/api/todos/${todoA.id}`, { cookie: cookieA });
        assert.equal(del.status, 200);
        assert.deepEqual(del.data, { ok: true, undoKind: 'todo', undoId: todoA.id });

        const afterDel = await req('GET', '/api/todos', { cookie: cookieA });
        assert.equal(afterDel.data.todos.some((item) => item.id === todoA.id), false);
        assert.equal(afterDel.data.summary.total, 0);
        assert.equal(
          (
            await req('PUT', `/api/todos/${todoA.id}`, {
              cookie: cookieA,
              body: { title: '软删除后不可直接编辑' },
            })
          ).status,
          404
        );
      });

      await t.test('2. 灵感 CRUD 与随机漫步：#标签 提取、标签/关键词筛选、random、更新内容', async () => {
        const created = await req('POST', '/api/sparks', {
          cookie: cookieA,
          body: {
            content: '周末做一个 #灵感/产品 原型 支持 #AI 摘要与 #随笔',
            color: 'magenta',
          },
        });
        assert.equal(created.status, 201);
        sparkA = created.data.spark;
        assert.equal(sparkA.color, 'magenta');
        const extracted = sparkA.tags.split(',');
        assert.ok(extracted.includes('灵感/产品'), '应提取层级行内标签');
        assert.ok(extracted.includes('AI'));
        assert.ok(extracted.includes('随笔'));

        const byTagPrefix = await req(
          'GET',
          `/api/sparks?tag=${encodeURIComponent('灵感')}`,
          { cookie: cookieA }
        );
        assert.equal(byTagPrefix.status, 200);
        assert.ok(byTagPrefix.data.sparks.some((s) => s.id === sparkA.id), '父标签应命中子标签');
        assert.equal(byTagPrefix.data.stats.total, 1);
        assert.equal(byTagPrefix.data.heatmap.length, 84);
        assert.ok(byTagPrefix.data.tags.some((tag) => tag.name === '灵感/产品'));

        const byTagExact = await req('GET', '/api/sparks?tag=AI', { cookie: cookieA });
        assert.ok(byTagExact.data.sparks.some((s) => s.id === sparkA.id));

        const byKeyword = await req(
          'GET',
          `/api/sparks?q=${encodeURIComponent('摘要')}`,
          { cookie: cookieA }
        );
        assert.ok(byKeyword.data.sparks.some((s) => s.id === sparkA.id));

        const missTag = await req(
          'GET',
          `/api/sparks?tag=${encodeURIComponent('不存在的标签')}`,
          { cookie: cookieA }
        );
        assert.equal(missTag.data.sparks.length, 0);

        const random = await req('GET', '/api/sparks/random', { cookie: cookieA });
        assert.equal(random.status, 200);
        assert.ok(random.data.spark, 'random 应返回一条未删除灵感');
        assert.equal(random.data.spark.id, sparkA.id);
        assert.equal(random.data.spark.user_id, sparkA.user_id);

        updatedSparkContent = '迭代后的 #AI 工作流草稿 #产品';
        const updated = await req('PUT', `/api/sparks/${sparkA.id}`, {
          cookie: cookieA,
          body: { content: updatedSparkContent, tags: '', color: 'purple', pinned: true },
        });
        assert.equal(updated.status, 200);
        assert.equal(updated.data.spark.content, updatedSparkContent);
        assert.equal(updated.data.spark.color, 'purple');
        assert.equal(updated.data.spark.pinned, 1);
        const newTags = updated.data.spark.tags.split(',');
        assert.ok(newTags.includes('AI'));
        assert.ok(newTags.includes('产品'));
        assert.ok(!newTags.includes('随笔'), '更新内容后应重新提取标签');

        const pinned = await req('GET', '/api/sparks?pinned=1', { cookie: cookieA });
        assert.equal(pinned.data.sparks.length, 1);
        assert.equal(pinned.data.sparks[0].id, sparkA.id);
      });

      await t.test('3. 灵感 ↔ 待办双向联动：to-todo 生成待办并建立双向关联', async () => {
        const toTodo = await req('POST', `/api/sparks/${sparkA.id}/to-todo`, {
          cookie: cookieA,
        });
        assert.equal(toTodo.status, 201);
        assert.equal(toTodo.data.alreadyLinked, false);
        linkedTodo = toTodo.data.todo;
        assert.equal(linkedTodo.source_spark_id, sparkA.id);
        assert.equal(linkedTodo.category, '灵感转化');
        assert.equal(linkedTodo.status, 'todo');
        assert.ok(linkedTodo.title.includes('迭代后的'), '标题应来自灵感首行');
        assert.ok(!linkedTodo.title.includes('#AI'), '标题应剥离行内标签');

        const todoList = await req('GET', '/api/todos', { cookie: cookieA });
        const hydrated = todoList.data.todos.find((item) => item.id === linkedTodo.id);
        assert.ok(hydrated);
        assert.equal(hydrated.source_spark_preview, updatedSparkContent.slice(0, 80));

        const sparkList = await req('GET', '/api/sparks', { cookie: cookieA });
        const linkedSpark = sparkList.data.sparks.find((s) => s.id === sparkA.id);
        assert.equal(linkedSpark.linked_todo_id, linkedTodo.id);
        assert.equal(linkedSpark.linked_todo_title, linkedTodo.title);
        assert.equal(linkedSpark.linked_todo_status, 'todo');

        // 重复转化应复用已有待办，避免重复建单
        const again = await req('POST', `/api/sparks/${sparkA.id}/to-todo`, {
          cookie: cookieA,
        });
        assert.equal(again.status, 200);
        assert.equal(again.data.alreadyLinked, true);
        assert.equal(again.data.todo.id, linkedTodo.id);

        // 待办状态变更后，灵感侧实时反映关联状态
        await req('PUT', `/api/todos/${linkedTodo.id}`, {
          cookie: cookieA,
          body: { status: 'done' },
        });
        const sparkList2 = await req('GET', '/api/sparks', { cookie: cookieA });
        assert.equal(
          sparkList2.data.sparks.find((s) => s.id === sparkA.id).linked_todo_status,
          'done'
        );
      });

      await t.test('4. 软删除与 /api/undo 防误删体系：删除待办与灵感后恢复原记录', async () => {
        const todoRes = await req('POST', '/api/todos', {
          cookie: cookieA,
          body: { title: '误删待办恢复校验', priority: 'medium', category: '校验' },
        });
        const sparkRes = await req('POST', '/api/sparks', {
          cookie: cookieA,
          body: { content: '误删灵感恢复校验 #恢复测试' },
        });
        assert.equal(todoRes.status, 201);
        assert.equal(sparkRes.status, 201);
        const todoId = todoRes.data.todo.id;
        const sparkId = sparkRes.data.spark.id;

        const delTodo = await req('DELETE', `/api/todos/${todoId}`, { cookie: cookieA });
        assert.equal(delTodo.status, 200);
        assert.deepEqual(delTodo.data, { ok: true, undoKind: 'todo', undoId: todoId });
        const delSpark = await req('DELETE', `/api/sparks/${sparkId}`, { cookie: cookieA });
        assert.equal(delSpark.status, 200);
        assert.deepEqual(delSpark.data, { ok: true, undoKind: 'spark', undoId: sparkId });

        assert.equal(
          (await req('GET', '/api/todos', { cookie: cookieA })).data.todos.some(
            (item) => item.id === todoId
          ),
          false
        );
        assert.equal(
          (await req('GET', '/api/sparks', { cookie: cookieA })).data.sparks.some(
            (s) => s.id === sparkId
          ),
          false
        );
        assert.equal((await req('GET', '/api/sparks/random', { cookie: cookieA })).data.spark.id, sparkA.id);

        const undoTodo = await req('POST', '/api/undo', {
          cookie: cookieA,
          body: { kind: 'todo', id: todoId },
        });
        assert.equal(undoTodo.status, 200);
        assert.deepEqual(undoTodo.data, { ok: true });
        const undoSpark = await req('POST', '/api/undo', {
          cookie: cookieA,
          body: { kind: 'spark', id: sparkId },
        });
        assert.equal(undoSpark.status, 200);
        assert.deepEqual(undoSpark.data, { ok: true });

        const restoredTodo = (await req('GET', '/api/todos', { cookie: cookieA })).data.todos.find(
          (item) => item.id === todoId
        );
        assert.ok(restoredTodo);
        assert.equal(restoredTodo.title, '误删待办恢复校验');
        const restoredSpark = (await req('GET', '/api/sparks', { cookie: cookieA })).data.sparks.find(
          (s) => s.id === sparkId
        );
        assert.ok(restoredSpark);
        assert.equal(restoredSpark.content, '误删灵感恢复校验 #恢复测试');
        assert.ok(restoredSpark.tags.split(',').includes('恢复测试'));

        assert.equal(
          (await req('POST', '/api/undo', { cookie: cookieA, body: { kind: 'todo', id: 0 } }))
            .status,
          400
        );
        assert.equal(
          (
            await req('POST', '/api/undo', {
              cookie: cookieA,
              body: { kind: 'unsupported', id: todoId },
            })
          ).status,
          400
        );
      });

      await t.test('5. 跨用户权限隔离：用户 B 无法修改/删除/撤销用户 A 的私有待办或灵感', async () => {
        const todoRes = await req('POST', '/api/todos', {
          cookie: cookieA,
          body: { title: 'A 的私密待办', category: '隐私' },
        });
        const sparkRes = await req('POST', '/api/sparks', {
          cookie: cookieA,
          body: { content: 'A 的私密灵感 #私密' },
        });
        assert.equal(todoRes.status, 201);
        assert.equal(sparkRes.status, 201);
        const todoId = todoRes.data.todo.id;
        const sparkId = sparkRes.data.spark.id;

        // B 的列表与随机漫步均不可见 A 的数据
        assert.equal((await req('GET', '/api/todos', { cookie: cookieB })).data.todos.length, 0);
        assert.equal((await req('GET', '/api/sparks', { cookie: cookieB })).data.sparks.length, 0);
        assert.equal((await req('GET', '/api/sparks/random', { cookie: cookieB })).data.spark, null);

        for (const [method, endpoint, body] of [
          ['PUT', `/api/todos/${todoId}`, { title: '被 B 篡改' }],
          ['DELETE', `/api/todos/${todoId}`, undefined],
          ['PUT', `/api/sparks/${sparkId}`, { content: '被 B 篡改' }],
          ['DELETE', `/api/sparks/${sparkId}`, undefined],
          ['POST', `/api/sparks/${sparkId}/to-todo`, undefined],
        ]) {
          const res = await req(method, endpoint, { cookie: cookieB, body });
          assert.equal(res.status, 404, `用户 B 调用 ${method} ${endpoint} 必须被拒绝`);
        }

        // A 软删除后，B 也不得撤销 A 的记录；A 本人可以撤销
        assert.equal((await req('DELETE', `/api/todos/${todoId}`, { cookie: cookieA })).status, 200);
        assert.equal((await req('DELETE', `/api/sparks/${sparkId}`, { cookie: cookieA })).status, 200);
        for (const [kind, id] of [
          ['todo', todoId],
          ['spark', sparkId],
        ]) {
          assert.equal(
            (await req('POST', '/api/undo', { cookie: cookieB, body: { kind, id } })).status,
            404,
            `用户 B 不得撤销用户 A 的 ${kind}`
          );
          assert.equal(
            (await req('POST', '/api/undo', { cookie: cookieA, body: { kind, id } })).status,
            200
          );
        }

        const todoAView = await req('GET', '/api/todos', { cookie: cookieA });
        assert.equal(
          todoAView.data.todos.find((item) => item.id === todoId)?.title,
          'A 的私密待办'
        );
        const sparkAView = await req('GET', '/api/sparks', { cookie: cookieA });
        assert.equal(
          sparkAView.data.sparks.find((s) => s.id === sparkId)?.content,
          'A 的私密灵感 #私密'
        );
        assert.equal((await req('GET', '/api/todos', { cookie: cookieB })).data.todos.length, 0);

        // 未登录访问受保护接口统一 401
        for (const [method, endpoint, body] of [
          ['GET', '/api/todos', undefined],
          ['GET', '/api/sparks', undefined],
          ['GET', '/api/sparks/random', undefined],
          ['POST', '/api/undo', { kind: 'todo', id: todoId }],
        ]) {
          assert.equal((await req(method, endpoint, { body })).status, 401);
        }
      });

      await t.test('6. /api/health 仅返回安全健康态，不泄露端口与技术栈版本号', async () => {
        const res = await req('GET', '/api/health');
        assert.equal(res.status, 200);
        assert.deepEqual(res.data, { status: 'ok' });
        assert.deepEqual(Object.keys(res.data), ['status']);
        const raw = JSON.stringify(res.data);
        assert.ok(!raw.includes(String(server.address().port)), '健康检查不得泄露监听端口');
        assert.ok(!raw.includes(process.version), '健康检查不得泄露 Node.js 版本号');
        for (const hint of ['express', 'sqlite', 'node', 'version', 'uptime', 'memory', 'port']) {
          assert.ok(!raw.toLowerCase().includes(hint), `健康检查不得泄露技术栈信息: ${hint}`);
        }
      });
    } finally {
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeIdleConnections?.();
      });
      closeDb();
      for (const file of [TMP_DB, `${TMP_DB}-wal`, `${TMP_DB}-shm`]) {
        fs.rmSync(file, { force: true });
      }
    }
  }
);
