// Opskrifter on HA: the PodVoice add-on's published recipe catalog through our integration (podvoice.recipes_snapshot,
// custom_components/podvoice/recipes_bridge.py), never from the add-on directly. The catalog changes only when a
// recipe is uploaded, so it is read when the page starts (the Home tile keeps it warm), after a resync and every
// ten minutes; the screen draws the last catalog read at once. Each recipe is validated here; a malformed one is
// left out, never guessed. The cooking session (the active recipe, ticked steps) is the wall's own
// (screens/recipe/session.ts).
import {keepPreviousData, useQuery, useQueryClient} from '@tanstack/react-query';
import type {QueryClient} from '@tanstack/react-query';
import {z} from 'zod';
import {useLast} from '../query/kept';
import {useTogether} from '../query/together';
import {readTrace, type FaultTrace} from '../diagnostics/cause';
import {haKeys, READ_RETRY_MS, readService, serviceResponse, subscribeHa, transport, useLink} from './transport';

const text = (max: number) => z.string().trim().min(1).max(max);
const url = z.string().max(2048).regex(/^https?:\/\//);

// Imported sites may supply empty or overlong optional metadata. Omit only the unusable labels;
// source, images, ingredients and instructions still have to pass their full checks.
const optionalText = (max: number) => z.string().trim()
  .transform(value => value && value.length <= max ? value : undefined).optional();
const categories = z.preprocess(
  value => Array.isArray(value) ? value.slice(0, 12) : value,
  z.array(z.string().trim()).max(12).transform(names => names.filter(name => name && name.length <= 60)),
);
// The importer supplies an entry per step, the bundled catalogue a sparse map. Preserve the step indices.
const phases = z.union([
  z.record(z.string().regex(/^\d{1,3}$/), z.string().trim()),
  z.array(z.string().trim()).max(200),
]).transform(headings => Object.fromEntries(
  Object.entries(headings).filter(([, heading]) => heading && heading.length <= 400),
));

export const recipeSchema = z.looseObject({
  title: text(256),
  steps: z.array(text(4000)).min(1).max(200),
  categories: categories.optional(),
  publisher: optionalText(120),
  portions: optionalText(80),
  waiting: optionalText(120),
  baking: optionalText(120),
  cookingTime: optionalText(120),
  totalTime: optionalText(120),
  description: optionalText(1200),
  image: z.preprocess(value => value === '' ? undefined : value, url.optional()),
  images: z.array(url).max(30).optional(),
  ingredients: z.array(text(400)).max(120).optional(),
  groups: z.array(z.looseObject({title: text(120), lines: z.array(text(400)).max(200)})).max(20).optional(),
  // Step index → phase title (»Æltning«), the phase starting at that step.
  phases: phases.optional(),
  createdAt: z.number().optional(),
  source: z.looseObject({url, uploadedAt: z.number().optional()}),
});
export type Recipe = z.infer<typeof recipeSchema>;

const replySchema = z.union([
  z.looseObject({ok: z.literal(true), recipes: z.array(z.unknown()).max(500)}),
  z.looseObject({ok: z.literal(false), error: z.string().max(80)}),
]);

export type RecipesRead = {ok: true; recipes: Recipe[]} | {ok: false; error: string; trace?: FaultTrace};

// Every recipe the panel can draw, once per source URL (the add-on's identity of a recipe).
export function readRecipes(rows: readonly unknown[]): Recipe[] {
  const seen = new Set<string>();
  const recipes: Recipe[] = [];
  for (const row of rows) {
    const parsed = recipeSchema.safeParse(row);
    if (!parsed.success || seen.has(parsed.data.source.url)) continue;
    seen.add(parsed.data.source.url);
    recipes.push(parsed.data);
  }
  return recipes;
}

export const recipesKey = (generation: number) => [...haKeys.read, 'recipes', generation] as const;

export async function readRecipeCatalog(source = transport): Promise<RecipesRead> {
  const result = await readService('recipes_snapshot', {}, replySchema, source);
  if (!result.ok) {
    const trace = readTrace(result);
    const error = trace.cause === 'timeout' ? 'timeout'
      : result.reason === 'unreadable' ? 'unreadable' : result.outcome;
    return {ok: false, error, trace};
  }
  // Only a local transport failure can supply a trace. Discard extra fields from the bridge.
  if (!result.value.ok) return {ok: false, error: result.value.error};
  return {ok: true, recipes: readRecipes(result.value.recipes)};
}

export function useRecipes() {
  const {connected, generation} = useLink();
  const read = useQuery({
    // Pause automatic refreshes for every catalogue observer. Reconnect starts a fresh generation.
    enabled: connected,
    queryKey: recipesKey(generation),
    staleTime: 5 * 60_000,
    gcTime: 30 * 60_000,
    // A failed read is tried again soon; the last good catalog stands meanwhile.
    refetchInterval: ({state}) => state.data?.ok === false ? READ_RETRY_MS : 10 * 60_000,
    // A new generation (the wall woke up) keeps the last catalog on screen while it is read again.
    placeholderData: previous => previous,
    queryFn: () => readRecipeCatalog(),
  });
  const good = useLast('recipes', read.data?.ok ? read.data : undefined);
  // A disabled query without a catalogue is pending in the cache, but nothing is loading on screen.
  const data: RecipesRead | undefined = good ?? read.data ?? (connected ? undefined : {ok: false, error: 'not_connected'});
  const isPending = connected && read.isPending;
  return useTogether({...read, data, isPending}, !isPending);
}

// »Slet opskrift« (Opskrift, after the kit's confirmation): one delete through our integration
// (podvoice.recipe_delete), the recipe named by its source link. Sent once, never again by itself; an unknown outcome
// is said as such. Once the add-on has deleted it, the catalog on screen leaves it out at once (every generation's
// read), and the next read confirms it.
const deleteSchema = z.union([
  z.looseObject({ok: z.literal(true)}),
  z.looseObject({ok: z.literal(false), error: z.string().max(80)}),
]);

export type RecipeDeleted = {ok: true} | {ok: false; error: string};

export async function deleteRecipe(client: QueryClient, url: string): Promise<RecipeDeleted> {
  const result = await serviceResponse(
    {domain: 'podvoice', service: 'recipe_delete', data: {url}, returnResponse: true},
    deleteSchema,
  );
  if (!result.ok) return {ok: false, error: result.outcome === 'rejected' ? 'service_unavailable' : 'unknown'};
  if (!result.value.ok) return {ok: false, error: result.value.error};
  client.setQueriesData<RecipesRead>({queryKey: [...haKeys.read, 'recipes']}, data =>
    (data?.ok ? {ok: true, recipes: data.recipes.filter(recipe => recipe.source.url !== url)} : data));
  void client.invalidateQueries({queryKey: [...haKeys.read, 'recipes']});
  return {ok: true};
}

// Uploadhistorik and the iPhone shortcut (podvoice.recipe_uploads, the add-on's upload journal): the latest uploads
// with their status, the shortcut's version and whether an iPhone posted with an older one, the address it posts to
// and, for a Home Assistant administrator, the upload code. Read while Opskrifter is open, every minute.
const uploadSchema = z.looseObject({
  id: z.string().max(128),
  url: z.string().max(2048).optional(),
  title: z.string().max(256).optional(),
  status: z.string().max(40).optional(),
  message: z.string().max(400).optional(),
  // The add-on's closed reason on a rejected or failed upload (not_found, timeout, …), and on a duplicate the
  // existing recipe's own link.
  reason: z.string().max(40).optional(),
  existing: z.string().max(2048).optional(),
  receivedAt: z.number().optional(),
  updatedAt: z.number().optional(),
});
export type RecipeUpload = z.infer<typeof uploadSchema>;

const shortcutSchema = z.looseObject({
  version: z.number().nullable(),
  outdated: z.boolean(),
  address: z.string().max(2048).nullable(),
  uploadCodeSet: z.boolean(),
  uploadCode: z.string().max(512).nullable(),
  // Whether this Home Assistant has an address away from home (an older integration does not say).
  external: z.boolean().optional(),
  // Whether this build carries the signed shortcut (an older integration does not say): else nothing to set up.
  ready: z.boolean().optional(),
});
export type RecipeShortcut = z.infer<typeof shortcutSchema>;

const uploadsReplySchema = z.union([
  z.looseObject({ok: z.literal(true), uploads: z.array(z.unknown()).max(100).nullable(), shortcut: shortcutSchema}),
  z.looseObject({ok: z.literal(false), error: z.string().max(80)}),
]);

// What the screen shows: the latest uploads (null: never read), the shortcut (null: not offered) and whether the last
// read failed (the shown rows may then be older; a failed read keeps the last good one).
export interface RecipeUploadsRead {
  uploads: RecipeUpload[] | null;
  shortcut: RecipeShortcut | null;
  failed: boolean;
}

export function readUploads(rows: readonly unknown[]): RecipeUpload[] {
  return rows.flatMap(row => {
    const parsed = uploadSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

export const recipeUploadsKey = [...haKeys.read, 'recipe-uploads'] as const;

export function useRecipeUploads(generation: number) {
  const client = useQueryClient();
  const queryKey = [...recipeUploadsKey, generation] as const;
  return useQuery({
    queryKey,
    staleTime: 30_000,
    gcTime: 30 * 60_000,
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<RecipeUploadsRead> => {
      const previous = client.getQueryData<RecipeUploadsRead>(queryKey) ?? client
        .getQueriesData<RecipeUploadsRead>({queryKey: recipeUploadsKey}).map(([, data]) => data).find(Boolean);
      const result = await readService('recipe_uploads', {}, uploadsReplySchema);
      const value = result.ok ? result.value : null;
      if (!value?.ok) {
        return {uploads: previous?.uploads ?? null, shortcut: previous?.shortcut ?? null, failed: true};
      }
      return {
        uploads: value.uploads ? readUploads(value.uploads) : (previous?.uploads ?? null),
        shortcut: value.shortcut,
        failed: !value.uploads,
      };
    },
  });
}

// The iPhone shortcut's setup link (podvoice/recipe_setup_link, custom_components/podvoice/recipe_setup.py): the page
// the wall's QR code opens on the iPhone. It gets the shortcut and connects it there, so nobody copies an address or
// a code and the wall shows neither. Only a Home Assistant administrator gets a link (denied: HA said so); it lives
// `expiresIn` seconds, and the wall asks for a new one before then. The path is short: fewer modules, read from
// farther away.
const setupLinkSchema = z.looseObject({
  path: z.string().regex(/^\/api\/podvoice\/g\/[A-Za-z0-9_-]{16,64}$/),
  expires_in: z.number().positive().max(86_400),
});

export type SetupLink = {ok: true; path: string; expiresIn: number}
  | {ok: false; denied: boolean};

export async function mintSetupLink(source = transport): Promise<SetupLink> {
  const hass = source.current();
  if (!hass || !source.connected()) return {ok: false, denied: false};
  try {
    const parsed = setupLinkSchema.safeParse(await hass.callWS({type: 'podvoice/recipe_setup_link'}));
    return parsed.success ? {ok: true, path: parsed.data.path, expiresIn: parsed.data.expires_in}
      : {ok: false, denied: false};
  } catch (error) {
    const code = typeof error === 'object' && error !== null ? (error as {code?: unknown}).code : undefined;
    return {ok: false, denied: code === 'unauthorized'};
  }
}

// The iPhones that send recipes (podvoice/recipe_phones_subscribe): first the connected ones, then each moment as it
// happens: a phone has opened the setup page, one is connected, a recipe has come (its id in the journal).
const phoneNames = z.array(z.string().max(80)).max(20);
const phoneEventSchema = z.discriminatedUnion('event', [
  z.looseObject({event: z.literal('phones'), phones: phoneNames}),
  z.looseObject({event: z.literal('scanned')}),
  z.looseObject({event: z.literal('connected'), phones: phoneNames}),
  z.looseObject({event: z.literal('receipt'), id: z.string().max(128)}),
]);
export type PhoneEvent = z.infer<typeof phoneEventSchema>;

/** Follows the iPhones until the returned stop is called (an older integration says nothing). */
export function watchPhones(onEvent: (event: PhoneEvent) => void): () => void {
  return subscribeHa({type: 'podvoice/recipe_phones_subscribe'}, message => {
    const parsed = phoneEventSchema.safeParse(message);
    if (parsed.success) onEvent(parsed.data);
  });
}

// »Tilføj opskrift« (Opskrifter → +): one link through our integration (podvoice.recipe_add) to the add-on's import,
// the iPhone shortcut's own path without the upload code. The answer is the add-on's receipt (received/importing while
// the page is fetched; the journal, podvoice.recipe_uploads, says how it ended) or a closed error. Sent once per press.
const addSchema = z.union([
  z.looseObject({
    ok: z.literal(true),
    id: z.string().max(128),
    status: z.string().max(40),
    reason: z.string().max(40).optional(),
    title: z.string().max(256).optional(),
    existing: z.string().max(2048).optional(),
  }),
  z.looseObject({ok: z.literal(false), error: z.string().max(80)}),
]);

export type RecipeAddAnswer =
  | {ok: true; id: string; status: string; reason?: string | undefined; title?: string | undefined;
    existing?: string | undefined}
  | {ok: false; error: string};

export async function addRecipe(url: string, retry: boolean): Promise<RecipeAddAnswer> {
  const result = await serviceResponse(
    {domain: 'podvoice', service: 'recipe_add', data: {url, retry}, returnResponse: true},
    addSchema,
  );
  if (!result.ok) {
    return {ok: false, error: result.outcome === 'not_sent' ? 'not_connected'
      : result.outcome === 'rejected' ? 'service_unavailable' : 'unknown'};
  }
  return result.value;
}

// One read of the upload journal outside the screen's query (an add in progress follows its receipt by id).
export async function readUploadRows(): Promise<RecipeUpload[] | null> {
  const result = await serviceResponse(
    {domain: 'podvoice', service: 'recipe_uploads', data: {}, returnResponse: true},
    uploadsReplySchema,
  );
  if (!result.ok || !result.value.ok || !result.value.uploads) return null;
  return readUploads(result.value.uploads);
}

export const recipesKeyAll = [...haKeys.read, 'recipes'] as const;
