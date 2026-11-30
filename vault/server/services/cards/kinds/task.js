'use strict';

// The task card (docs/cards.md). Its shape and strict checks live in services/chatUiCatalog.js (unchanged, so cards already stored in
// chats stay valid). Its buttons act through Tasks' own helper, never raw SQL, so ticking a task from a card does everything ticking it
// in Tasks does (routes/tasks.js changeTaskStatus).

const catalog = require('../../chatUiCatalog');

const ACTIONS = ['toggleTaskComplete', 'openTask'];

module.exports = {
  name: 'task',
  componentType: catalog.COMPONENT_TYPES.TASK_CARD,
  actions: ACTIONS,
  validate: (envelope) => catalog.validateEnvelope(envelope),
  /** The button's context must name this card's own task. */
  contextOk: (envelope, context) => !!context && Number.isSafeInteger(context.taskId) && envelope.dataModel['/taskId'] === context.taskId,
  /** Run a button. Returns the new state, or { notFound: true } when the task is not this person's. */
  async run(db, userId, actionName, context) {
    const { rows } = await db.query('SELECT id, status FROM tasks WHERE id=$1 AND "userId"=$2', [context.taskId, userId]);
    if (!rows[0]) return { notFound: true };
    const wasDone = rows[0].status === 'done';
    const completed = actionName === 'toggleTaskComplete' ? !wasDone : wasDone;
    if (actionName === 'toggleTaskComplete') {
      await require('../../../routes/tasks').changeTaskStatus(userId, context.taskId, completed ? 'done' : 'todo', 'from a chat card');
    }
    return { taskId: context.taskId, completed, status: completed ? 'done' : 'todo' };
  },
  applyState: (envelope, state) => catalog.applyActionState(envelope, { completed: state.completed }),
};
