const catalogUrl = '/api/agent/tools';
const recipeTools = ['search_recipes', 'get_recipe'] as const;
type RecipeTool = (typeof recipeTools)[number];

type WebMcpContext = {
  registerTool(tool: {
    name: RecipeTool;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations: { readOnlyHint: true; untrustedContentHint: true };
    execute: (input: unknown) => Promise<{ content: { type: 'text'; text: string }[] }>;
  }): void | Promise<void>;
};

const publicRequest = { credentials: 'omit', redirect: 'error' } as const;
let registration: Promise<void> | undefined;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readArguments(name: RecipeTool, input: unknown) {
  if (!isObject(input)) throw new Error('Recipe tool arguments must be an object.');

  if (name === 'get_recipe') {
    const { slug } = input;
    if (typeof slug !== 'string' || !slug || slug.length > 510 || [...slug].length > 255) {
      throw new Error('Expected a recipe slug of 1 to 255 characters.');
    }
    return { slug };
  }

  const { query = '', limit } = input;
  if (typeof query !== 'string') throw new Error('Expected a search query string.');
  const words = query.trim();
  if (words.length > 200 || [...words].length > 100) {
    throw new Error('Search queries must be at most 100 characters.');
  }
  if (
    limit !== undefined &&
    (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 20)
  ) {
    throw new Error('Search limit must be an integer from 1 to 20.');
  }
  return { query: words, limit };
}

async function discoverTools(context: WebMcpContext): Promise<void> {
  const response = await fetch(catalogUrl, publicRequest);
  if (!response.ok) return;
  const catalog: unknown = await response.json();
  if (!isObject(catalog)) return;
  const tools = catalog['tools'];
  if (!Array.isArray(tools)) return;

  const register = async (name: RecipeTool) => {
    const definition: unknown = tools.find(
      (tool: unknown) => isObject(tool) && tool['name'] === name && tool['requiresSignIn'] === false
    );
    if (!isObject(definition)) return;
    const { description, inputSchema } = definition;
    if (
      typeof description !== 'string' ||
      !isObject(inputSchema) ||
      inputSchema['type'] !== 'object'
    ) {
      return;
    }

    await context.registerTool({
      name,
      description,
      inputSchema,
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input) {
        const result = await fetch(`${catalogUrl}/${name}`, {
          ...publicRequest,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(readArguments(name, input)),
        });
        if (!result.ok) throw new Error(`Recipe tool request failed (${result.status}).`);
        return { content: [{ type: 'text', text: JSON.stringify(await result.json()) }] };
      },
    });
  };
  await Promise.allSettled(recipeTools.map(register));
}

export function registerRecipeTools(): Promise<void> | undefined {
  if (typeof document === 'undefined' || typeof navigator === 'undefined') return;
  const navigatorContext = (navigator as Navigator & { modelContext?: WebMcpContext }).modelContext;
  const context =
    typeof navigatorContext?.registerTool === 'function'
      ? navigatorContext
      : (document as Document & { modelContext?: WebMcpContext }).modelContext;
  if (typeof context?.registerTool !== 'function') return;
  return (registration ??= discoverTools(context).catch(() => undefined));
}
