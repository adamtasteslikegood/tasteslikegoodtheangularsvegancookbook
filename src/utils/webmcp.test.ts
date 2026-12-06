import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const catalogUrl = '/api/agent/tools';
const search = {
  name: 'search_recipes',
  description: 'Search published recipes.',
  requiresSignIn: false,
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' }, limit: { type: 'integer', maximum: 20 } },
    additionalProperties: false,
  },
};
const get = {
  name: 'get_recipe',
  description: 'Get a published recipe.',
  requiresSignIn: false,
  inputSchema: {
    type: 'object',
    properties: { slug: { type: 'string' } },
    required: ['slug'],
    additionalProperties: false,
  },
};
const recipe = { name: '<img src=x onerror=alert(1)>' };

describe('WebMCP recipe tools', () => {
  const registerTool = vi.fn<(tool: { execute: (input: unknown) => Promise<unknown> }) => void>();
  const fetchMock = vi.fn<typeof fetch>();
  const load = async () => (await import('./webmcp')).registerRecipeTools;

  beforeEach(() => {
    vi.resetModules();
    registerTool.mockReset();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url) =>
      Response.json(
        url === catalogUrl
          ? {
              tools: [
                search,
                get,
                get,
                ...['generate_recipe', 'generate_recipe_image', 'get_generation_status'].map(
                  (name) => ({ ...search, name })
                ),
              ],
            }
          : recipe
      )
    );
    vi.stubGlobal('document', {});
    vi.stubGlobal('navigator', { modelContext: { registerTool } });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('does not discover tools without browser support or on the server', async () => {
    const start = await load();
    vi.stubGlobal('document', undefined);
    await start();
    vi.stubGlobal('document', {});
    vi.stubGlobal('navigator', {});
    await start();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(registerTool).not.toHaveBeenCalled();
  });

  it('registers only the public recipe tools once, using the catalog schemas', async () => {
    const documentRegister = vi.fn();
    vi.stubGlobal('document', { modelContext: { registerTool: documentRegister } });
    const start = await load();
    await Promise.all([start(), start()]);
    await start();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([catalogUrl]);
    expect(documentRegister).not.toHaveBeenCalled();
    expect(registerTool.mock.calls.map(([tool]) => tool)).toEqual(
      [search, get].map(({ name, description, inputSchema }) => ({
        name,
        description,
        inputSchema,
        annotations: { readOnlyHint: true, untrustedContentHint: true },
        execute: expect.any(Function),
      }))
    );
  });

  it('uses document.modelContext in browsers with the current WebMCP API', async () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('document', { modelContext: { registerTool } });
    await (
      await load()
    )();
    expect(registerTool.mock.calls.map(([tool]) => tool)).toEqual([
      expect.objectContaining({ name: search.name }),
      expect.objectContaining({ name: get.name }),
    ]);
  });

  it('honors the catalog and quietly ignores discovery and registration failures', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ tools: [{ ...search, requiresSignIn: true }, get] })
    );
    registerTool.mockRejectedValueOnce(new Error('Unavailable context'));
    await expect((await load())()).resolves.toBeUndefined();
    expect(registerTool).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: get.name })
    );

    vi.resetModules();
    fetchMock.mockRejectedValueOnce(new Error('Offline'));
    await expect((await load())()).resolves.toBeUndefined();
    expect(registerTool).toHaveBeenCalledTimes(1);
  });

  it('still registers the second tool when registration of the first rejects', async () => {
    registerTool.mockRejectedValueOnce(new Error('Search tool unavailable'));
    await expect((await load())()).resolves.toBeUndefined();
    expect(registerTool.mock.calls.map(([tool]) => tool)).toEqual([
      expect.objectContaining({ name: search.name }),
      expect.objectContaining({ name: get.name }),
    ]);
  });

  it('posts only bounded arguments to the matching read endpoint and returns text', async () => {
    await (
      await load()
    )();
    const [runSearch, runGet] = registerTool.mock.calls.map(([tool]) => tool.execute);
    const searchResult = await runSearch({
      query: ' chili ',
      limit: 20,
      ignored: 'x'.repeat(11000),
    });
    const getResult = await runGet({ slug: 'smoky-chili' });
    const text = { content: [{ type: 'text', text: JSON.stringify(recipe) }] };
    expect(searchResult).toEqual(text);
    expect(getResult).toEqual(text);
    for (const [name, args] of [
      ['search_recipes', { query: 'chili', limit: 20 }],
      ['get_recipe', { slug: 'smoky-chili' }],
    ] as const) {
      expect(fetchMock).toHaveBeenCalledWith(
        `${catalogUrl}/${name}`,
        expect.objectContaining({
          method: 'POST',
          credentials: 'omit',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(args),
        })
      );
    }
    for (const args of [null, { query: 'x'.repeat(101) }, { limit: 21 }, { limit: 1.5 }]) {
      await expect(runSearch(args)).rejects.toThrow();
    }
    for (const args of [{}, { slug: '/' + 'x'.repeat(11000) }]) {
      await expect(runGet(args)).rejects.toThrow();
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);

    fetchMock.mockResolvedValueOnce(Response.json({ error: recipe.name }, { status: 404 }));
    await expect(runGet({ slug: 'missing' })).rejects.toThrow('404');
  });
});
