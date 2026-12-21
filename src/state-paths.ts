/** Bounded XState path planning, independent of the browser/native execution adapter. */
import { initialTransition, type AnyMachineSnapshot, type AnyStateMachine } from 'xstate';
import { getAdjacencyMap, serializeSnapshot, type AdjacencyMap, type SerializedSnapshot } from 'xstate/graph';

export type StatePathEvent = { type: string; [key: string]: unknown };
export type StatePathStep = { event: StatePathEvent; state: string };
export type StatePath = { id: string; name: string; steps: readonly StatePathStep[] };
export type StatePathTier = 'pr' | 'full';
export type StatePathPlan = {
  initialState: string;
  paths: readonly StatePath[];
  coverage: {
    states: readonly string[];
    transitions: readonly string[];
    reachableVertices: number;
    generatedPaths: number;
    tier: StatePathTier;
  };
};
export type StatePathOptions = {
  id: string;
  model: AnyStateMachine;
  events: readonly (string | StatePathEvent)[];
  tier?: StatePathTier;
  maxPaths?: number;
};

type Snapshot = { value: unknown; context?: unknown };
type Edge = { step: StatePathStep; target: SerializedSnapshot; firstVisit: boolean };
type Graph = Map<SerializedSnapshot, Edge[]>;

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(',')}}`;
  }
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error('State-path events and context must be JSON-serializable');
  return json;
}

function nameState(state: Snapshot): string {
  const value = state.value;
  if (typeof value !== 'string' && (!value || typeof value !== 'object')) {
    throw new Error('State-path models require named XState states');
  }
  const name = typeof value === 'string' ? value : stableJson(value);
  const context = state.context;
  if (context && typeof context === 'object' && Object.keys(context).length > 0) {
    return `${name} ${stableJson(context)}`;
  }
  return name;
}

function eventName(event: StatePathEvent): string {
  const { type, ...payload } = event;
  return Object.keys(payload).length === 0 ? type : `${type} ${stableJson(payload)}`;
}

// The first edge reaching each vertex in breadth-first order selects its
// shortest prefix. Keep one edge per transition, including parallel events.
function indexGraph(
  adjacency: AdjacencyMap<AnyMachineSnapshot, StatePathEvent>,
  start: SerializedSnapshot,
) {
  const graph: Graph = new Map();
  const states = new Set<string>();
  const transitions = new Set<string>();
  const queue = new Set([start]);
  for (const key of queue) {
    const vertex = adjacency[key];
    if (!vertex) throw new Error(`Missing state-path vertex ${key}`);
    const from = nameState(vertex.state);
    states.add(from);
    const edges: Edge[] = [];
    for (const { event, state } of Object.values(vertex.transitions)) {
      const target = serializeSnapshot(state);
      const step = { event, state: nameState(state) };
      edges.push({ step, target, firstVisit: !queue.has(target) });
      queue.add(target);
      transitions.add(`${from} --${eventName(event)}--> ${step.state}`);
    }
    graph.set(key, edges);
  }
  return { graph, states, transitions };
}

function maximalPaths(graph: Graph, start: SerializedSnapshot, tier: StatePathTier, id: string, maxPaths: number) {
  const paths: StatePathStep[][] = [];
  const steps: StatePathStep[] = [];
  const active = new Set([start]);
  const stack = [{ key: start, shortest: true, next: 0, extended: false }];

  function emit() {
    if (paths.length === maxPaths) {
      throw new Error(`State-path model ${id}: at least ${maxPaths + 1} paths exceed maxPaths=${maxPaths}`);
    }
    paths.push([...steps]);
  }

  // Every shortest prefix must cover every outgoing edge, even a cycle.
  // Other prefixes are full-tier only and can extend to unvisited states.
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    const edge = graph.get(frame.key)![frame.next++];
    if (!edge) {
      if (!frame.extended) emit();
      active.delete(frame.key);
      stack.pop();
      steps.pop();
      continue;
    }
    const shortest = frame.shortest && edge.firstVisit;
    const simple = tier === 'full' && !active.has(edge.target);
    if (!frame.shortest && !simple) continue;
    frame.extended = true;
    steps.push(edge.step);
    if (shortest || simple) {
      active.add(edge.target);
      stack.push({ key: edge.target, shortest, next: 0, extended: false });
    } else {
      emit();
      steps.pop();
    }
  }
  return paths.map((path) => ({ path, key: stableJson(path.map((step) => step.event)) }))
    .sort((left, right) => left.key.localeCompare(right.key))
    .map(({ path }) => path);
}

/**
 * PR paths reach every state and transition, including self-loops. The opt-in full
 * tier also adds simple paths. Both tiers fail closed on an exceeded path budget.
 */
export function generateStatePaths(spec: StatePathOptions): StatePathPlan {
  if (!spec.id.trim()) throw new Error('State-path model id must be non-empty');
  const tier = spec.tier ?? 'pr';
  if (tier !== 'pr' && tier !== 'full') throw new Error('Unknown state-path tier');
  const maxPaths = spec.maxPaths ?? (tier === 'pr' ? 40 : 200);
  if (!Number.isSafeInteger(maxPaths) || maxPaths < 1) {
    throw new Error('maxPaths must be a positive integer');
  }
  if (maxPaths > 400) throw new Error('maxPaths must not exceed 400');
  const events = spec.events.map((event) => typeof event === 'string' ? { type: event } : event);
  if (events.some((event) => !event.type?.trim())) {
    throw new Error('Every modeled event requires a non-empty type');
  }
  const uniqueEvents = new Map(events.map((event) => [stableJson(event), event]));
  if (uniqueEvents.size !== events.length) throw new Error('Duplicate modeled events');
  const options = {
    events: [...uniqueEvents].sort(([a], [b]) => a.localeCompare(b)).map(([, event]) => event),
    filterEvents: (snapshot: AnyMachineSnapshot, event: StatePathEvent) => snapshot.can(event),
    limit: Math.min(10_000, Math.max(100, maxPaths * 20)),
  };

  const [fromState] = initialTransition(spec.model);
  const initialState = nameState(fromState);
  const start = serializeSnapshot(fromState);
  const adjacency = getAdjacencyMap(spec.model, { ...options, fromState });
  const { graph, states, transitions } = indexGraph(adjacency, start);
  const paths = maximalPaths(graph, start, tier, spec.id, maxPaths);
  const traversed = new Set<string>();
  for (const path of paths) {
    let from = initialState;
    for (const step of path) {
      const to = step.state;
      traversed.add(`${from} --${eventName(step.event)}--> ${to}`);
      from = to;
    }
  }
  for (const edge of transitions) {
    if (!traversed.has(edge)) throw new Error(`State-path model ${spec.id}: uncovered transition ${edge}`);
  }
  return {
    initialState,
    paths: paths.map((path, index) => ({
      id: `${spec.id}-path-${String(index + 1).padStart(2, '0')}`,
      name: path.map((step) => eventName(step.event)).join(' > ') || 'initial',
      steps: path.map((step) => ({ ...step })),
    })),
    coverage: {
      states: [...states].sort(),
      transitions: [...transitions].sort(),
      reachableVertices: graph.size,
      generatedPaths: paths.length,
      tier,
    },
  };
}
