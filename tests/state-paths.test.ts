import assert from 'node:assert/strict';
import test from 'node:test';
import { assign, createMachine } from 'xstate';
import { generateStatePaths } from '../src/state-paths.js';

const dialog = createMachine({
  id: 'dialog',
  initial: 'closed',
  states: {
    closed: { on: { OPEN: 'open' } },
    open: {
      initial: 'viewing',
      states: {
        viewing: { on: { EDIT: 'editing' } },
        editing: { on: { CANCEL: 'viewing' } },
      },
      on: { CLOSE: 'closed' },
    },
  },
});

test('generates stable edge-covering paths across nested states and self-loops', () => {
  const spec = { id: 'dialog', model: dialog, events: ['OPEN', 'EDIT', 'CANCEL', 'CLOSE'] };
  const first = generateStatePaths(spec);
  assert.deepEqual(first, generateStatePaths({ ...spec, events: [...spec.events].reverse() }));
  assert.equal(first.initialState, 'closed');
  assert.deepEqual(first.coverage.states, ['closed', '{"open":"editing"}', '{"open":"viewing"}']);
  assert.equal(first.coverage.transitions.length, 5);
  assert.equal(first.coverage.generatedPaths, first.paths.length);
  assert.ok(first.paths.every((path) => path.id.startsWith('dialog-path-')));
  assert.ok(first.paths.some((path) => path.steps.some((step) => step.event.type === 'CANCEL')));
  assert.ok(first.paths.every((path) => path.steps.every((step) => first.coverage.states.includes(step.state))));
});

test('preserves context, guards, and distinct event payloads', () => {
  const model = createMachine({
    id: 'retry',
    initial: 'ready',
    context: { attempts: 0 },
    states: {
      ready: {
        on: {
          TRY: {
            guard: ({ context }) => context.attempts < 2,
            actions: assign({ attempts: ({ context }) => context.attempts + 1 }),
          },
        },
      },
    },
  });
  const plan = generateStatePaths({
    id: 'retry', model,
    events: [{ type: 'TRY', input: 'keyboard' }, { type: 'TRY', input: 'touch' }],
    maxPaths: 20,
  });
  assert.equal(plan.coverage.reachableVertices, 3);
  assert.equal(plan.coverage.transitions.length, 4);
  assert.ok(plan.coverage.states.some((name) => name.includes('"attempts":2')));
  assert.ok(plan.paths.some((path) => path.steps.length === 2));
  assert.ok(plan.paths.some((path) => path.steps.some((step) => step.event.input === 'touch')));
  assert.ok(plan.paths.every((path) => path.steps.length <= 2));
});

test('enforces a bounded full tier and represents an initial-only machine', () => {
  const initial = generateStatePaths({
    id: 'static', model: createMachine({ id: 'static', initial: 'ready', states: { ready: {} } }), events: [],
  });
  assert.deepEqual(initial.paths.map((path) => path.name), ['initial']);
  assert.deepEqual(initial.coverage.transitions, []);
  const pr = generateStatePaths({ id: 'dialog', model: dialog, events: ['OPEN', 'EDIT', 'CANCEL', 'CLOSE'] });
  const full = generateStatePaths({
    id: 'dialog', model: dialog, events: ['OPEN', 'EDIT', 'CANCEL', 'CLOSE'], tier: 'full',
  });
  assert.ok(full.paths.length >= pr.paths.length);
  assert.equal(full.coverage.tier, 'full');
  assert.throws(
    () => generateStatePaths({ id: 'dialog', model: dialog, events: ['OPEN', 'EDIT', 'CANCEL', 'CLOSE'], maxPaths: 1 }),
    /paths exceed maxPaths=1/,
  );
  assert.throws(() => generateStatePaths({ id: '', model: dialog, events: [] }), /id must be non-empty/);
  assert.throws(() => generateStatePaths({ id: 'd', model: dialog, events: ['OPEN', 'OPEN'] }), /Duplicate modeled events/);
});

function branchingModel(depth: number) {
  const states = Object.fromEntries(Array.from({ length: depth + 1 }, (_, index) => {
    const next = `s${index + 1}`;
    return [`s${index}`, index === depth ? {} : { on: { A: next, B: next } }];
  }));
  return createMachine({ id: 'choices', initial: 's0', states });
}

test('full planning stops at the first excess maximal path, even with few vertices', () => {
  const spec = { id: 'choices', model: branchingModel(6), events: ['A', 'B'], maxPaths: 8 };
  assert.equal(generateStatePaths(spec).paths.length, 7);
  assert.throws(() => generateStatePaths({ ...spec, tier: 'full' }), /at least 9 paths exceed maxPaths=8/);
});

test('full planning extends alternative prefixes without extending a repeated vertex', () => {
  const model = createMachine({
    initial: 'ready',
    states: {
      ready: { on: { OPEN: 'dialog', RESTORE: 'dialog' } },
      dialog: { on: { CLOSE: 'ready', SAVE: 'done' } },
      done: {},
    },
  });
  const spec = { id: 'dialog', model, events: ['RESTORE', 'OPEN', 'SAVE', 'CLOSE'], maxPaths: 3 };
  assert.deepEqual(generateStatePaths(spec).paths.map((path) => path.name),
    ['OPEN > CLOSE', 'OPEN > SAVE', 'RESTORE']);
  assert.deepEqual(generateStatePaths({ ...spec, tier: 'full' }).paths.map((path) => path.name),
    ['OPEN > CLOSE', 'OPEN > SAVE', 'RESTORE > SAVE']);
});

test('both tiers count a deep chain of guarded context updates as one path', () => {
  const count = 500;
  const model = createMachine({
    initial: 'ready',
    context: { index: 0 },
    states: {
      ready: {
        on: {
          NEXT: {
            guard: ({ context }) => context.index < count,
            actions: assign({ index: ({ context }) => context.index + 1 }),
          },
        },
      },
    },
  });
  for (const tier of ['pr', 'full'] as const) {
    const plan = generateStatePaths({ id: 'chain', model, events: ['NEXT'], tier, maxPaths: 25 });
    assert.equal(plan.coverage.reachableVertices, count + 1);
    assert.equal(plan.paths.length, 1);
    assert.equal(plan.paths[0]?.steps.length, count);
    assert.equal(plan.paths[0]?.steps.at(-1)?.state, 'ready {"index":500}');
  }
});
