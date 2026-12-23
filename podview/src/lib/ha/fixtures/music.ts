// Fake music services for tests and the browser journey: the PodVoice music bridge (queue, room move, radio), HA's
// media_player.play_media on a PodConnect room, and PodConnect's library reads for Find musik. Each answers like
// the real service and then changes the rooms' media_players the way PodConnect would, after a short delay.
import type {FakeHass} from '../ha-fixture';

const DELAY_MS = 60;
const uri = (index: number) => `spotify:track:${String(index).padStart(22, '0')}`;
const option = (index: number) => `${'a'.repeat(22)}${String(index).padStart(2, '0')}`;

// The catalogue every fake read draws from (title, artist).
export const FAKE_TRACKS = [
  {title: 'Re: Stacks', artist: 'Bon Iver'},
  {title: 'Skinny Love', artist: 'Bon Iver'},
  {title: 'Flume', artist: 'Bon Iver'},
  {title: 'Hey, Ma', artist: 'Bon Iver'},
  {title: 'Holocene', artist: 'Bon Iver'},
].map((track, index) => ({...track, uri: uri(index + 1), id: option(index + 1)}));

export const FAKE_STATIONS = [
  {id: 'p1', name: 'P1'},
  {id: 'p3', name: 'P3'},
  {id: 'p4-ostjylland', name: 'P4 Østjylland'},
  {id: 'p6-beat', name: 'P6 Beat'},
  {id: 'p8-jazz', name: 'P8 Jazz'},
];

// PodConnect's own room rules as podvoice.speaker_rooms answers them; empty = PodConnect places no speaker, so HA's
// areas decide. Tests set it before mounting.
export const fakeSpeakerRooms: {speakers: {entity_id: string; area_id: string; area_name: string}[]} = {speakers: []};

// PodConnect rooms that cannot play: `notReady` are rooms PodConnect Speakers reports as not available (radio_state's
// targets); `failStart` are rooms whose start PodConnect refuses as on Green (»r7: start failed«). Tests set them.
export const fakeSpeakers: {notReady: Set<string>; failStart: Set<string>} = {
  notReady: new Set(), failStart: new Set(),
};

// The household's Spotify profiles as PodConnect reports them on every room (podconnect_profiles) and changes them
// (podvoice.music_choose_profile). Off until a test calls fakeProfiles.install: a home with one account has no
// attribute, no service and no `account` in its lists. `refuse`: the next choice ends with this reason; `delayMs`: how
// long a login takes.
export interface FakeProfile {id: string; home: boolean; name: string; picture: string | null;
  state: 'ready' | 'needs_phone' | 'needs_login' | 'needs_update'}
export const FAKE_PROFILES: FakeProfile[] = [
  {id: 'p-home', home: true, name: 'Familien', picture: null, state: 'ready'},
  {id: 'p-nora', home: false, name: 'Nora', picture: null, state: 'ready'},
  {id: 'p-emil', home: false, name: 'Emil', picture: null, state: 'ready'},
];
// Nora's account is the one the family has chosen as Standard; the first account belongs to a person.
export const NORA_IS_STANDARD: FakeProfile[] = [
  {id: 'p-nora', home: true, name: 'Nora', picture: null, state: 'ready'},
  {id: 'p-home', home: false, name: 'Viggo', picture: null, state: 'ready'},
  {id: 'p-emil', home: false, name: 'Emil', picture: null, state: 'ready'},
];
export const fakeProfiles = {
  chosen: 'p-home', refuse: null as string | null, delayMs: 60, profiles: FAKE_PROFILES,
  /** PodConnect's own rule: the Standard comes first and has the flag. */
  standard(id: string): FakeProfile[] {
    return this.profiles.map(row => ({...row, home: row.id === id})).sort((a, b) => Number(b.home) - Number(a.home));
  },
  /** Gives every room the attribute (`more`: any part of it). */
  put(fake: FakeHass, more: Record<string, unknown> = {}) {
    const value = {home: 'p-home', chosen: this.chosen, playing: null, phase: 'ready', reason: null, loan_until: null,
      profiles: FAKE_PROFILES, ...more};
    Object.assign(this, {chosen: value.chosen, profiles: value.profiles});
    for (const {entity_id: entityId} of ROOMS) {
      const entity = fake.hass.states[entityId];
      if (entity) fake.patch(entityId, entity.state, {podconnect_profiles: structuredClone(value),
        podconnect_source: entity.attributes.podconnect_source ?? null});
    }
  },
  install(fake: FakeHass, more: Record<string, unknown> = {}) {
    Object.assign(this, {chosen: 'p-home', refuse: null, delayMs: 60});
    this.put(fake, more);
    // Every list says whose it is while it is not the household's, and a person's own playlists are named so.
    for (const name of ['playlists', 'recent', 'top_artists', 'shelf', 'picks', 'search', 'collection']) {
      const own = fake.handlerOf(`podvoice.music_${name}`);
      fake.handle(`podvoice.music_${name}`, async (...args) => {
        const account = this.chosen;
        const {response} = await own?.(...args) as {response: Record<string, unknown>};
        const who = this.profiles.find(row => row.id === account);
        if (!who || who.id === 'p-home') return {response};
        return {response: {...response, account, ...(name === 'playlists' ? {items: FAKE_OWN_PLAYLISTS.map(
          (row, index) => ({...row, uri: row.uri.replace(/.$/, who.name[0] ?? ''),
            name: `${who.name} liste ${String(index + 1)}`}))} : {})}};
      });
    }
    const answer = (ok: boolean, phase: string, reason: string | null) =>
      ({response: {ok, phase, reason, chosen: this.chosen, playing: null}});
    fake.handle('podvoice.music_choose_profile', data => new Promise(resolve => {
      const before = this.chosen, id = String(data.profile_id), refuse = this.refuse;
      this.refuse = null;
      this.put(fake, {...more, chosen: id, phase: 'switching'});
      setTimeout(() => {
        if (this.chosen !== id) resolve(answer(false, 'ready', 'superseded'));
        else {
          this.put(fake, {...more, chosen: refuse ? before : id, phase: refuse ? 'failed' : 'ready', reason: refuse});
          resolve(answer(!refuse, refuse ? 'failed' : 'ready', refuse));
        }
      }, this.delayMs);
    }));
    // A new Standard takes over from the old one where that was chosen; a guest who is chosen stays.
    fake.handle('podvoice.music_choose_standard', data => new Promise(resolve => {
      const id = String(data.profile_id), refuse = this.refuse;
      this.refuse = null;
      setTimeout(() => {
        const old = this.profiles.find(row => row.home)?.id;
        const chosen = this.chosen === old ? id : this.chosen;
        if (!refuse) this.put(fake, {...more, profiles: this.standard(id), chosen});
        resolve(answer(!refuse, 'ready', refuse));
      }, this.delayMs);
    }));
  },
};

// Find musik B (podvoice.music_search, music_moods, music_picks). `addon` is what the PodVoice add-on answers for
// »AI-valgt«; tests set it before mounting. Every read is recorded in fake.calls like any service.
// `contexts`: whether Spotify's recently played has contexts (podvoice.music_recent); `stale`: the integration
// answers its last good shelves after a failed read (a rate limit).
export const fakeFindMusic: {addon: 'up' | 'down' | 'ai_unavailable' | 'ai_failed' | 'ai_spent_today'
    | 'ai_spent_month'; rateLimited: boolean; contexts: boolean;
  stale: boolean; playlists: boolean; themeDelayMs: number} = {
  addon: 'up', rateLimited: false, contexts: true, stale: false, playlists: true,
  // A Stemning/Humør row's read takes this long (Green's own reads take about a second).
  themeDelayMs: 0,
};

// The account's own or followed playlists (»Jeres playlister«), as podvoice.music_playlists answers them.
export const FAKE_OWN_PLAYLISTS = ['Fredagsbar', 'Søndagsmorgen i køkkenet', 'Julehygge'].map((name, index) => ({
  kind: 'playlist', uri: `spotify:playlist:${String(index + 1).padStart(22, 'O')}`, name, byline: null,
  artwork: `https://i.scdn.co/image/own${String(index + 1)}`,
}));

// What was listened to as contexts, newest first (»Fortsæt med at lytte«), as podvoice.music_recent answers it.
export function fakeRecentContexts(now = Date.now()) {
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
  return [
    {kind: 'album', uri: `spotify:album:${'K'.padStart(22, 'B')}`, name: 'Kind of Blue', byline: null,
      artwork: 'https://i.scdn.co/image/kindofblue', played_at: ago(1)},
    {kind: 'playlist', uri: `spotify:playlist:${'S'.padStart(22, 'M')}`, name: 'Søndagsmorgen', byline: null,
      artwork: null, played_at: ago(0)},
    {kind: 'show', uri: `spotify:show:${'R'.padStart(22, 'F')}`, name: 'Radiofortællinger', byline: null,
      artwork: null, played_at: null},
  ];
}

const playlistUri = (index: number) => `spotify:playlist:${String(index).padStart(22, 'P')}`;
const cover = (index: number) => `https://i.scdn.co/image/fake${String(index)}`;

// The Stemning and Humør themes as podvoice.music_moods answers them (the add-on's own tables).
export const FAKE_MOODS = [
  {id: 'mood', label: 'Stemning', themes: [
    {id: 'morning_acoustic', title: 'En rolig morgen'}, {id: 'evening_jazz', title: 'Rolig aften'},
    {id: 'cooking', title: 'Musik til madlavningen'}, {id: 'italian', title: 'En italiensk aften'},
    {id: 'indie', title: 'Indie i baggrunden'}, {id: 'calm', title: 'En rolig stund'},
  ]},
  {id: 'feeling', label: 'Humør', themes: [
    {id: 'jazz_lounge', title: 'Jazz & lounge'}, {id: 'hiphop_rnb', title: 'Hiphop & R&B'},
    {id: 'pop_dance', title: 'Pop & dance'}, {id: 'relaxed_pop', title: 'Afslappet pop'},
    {id: 'deep_house', title: 'Deep house'}, {id: 'jazz_classics', title: 'Jazzklassikere'},
    {id: 'lounge', title: 'Lounge'}, {id: 'nineties_techno', title: '90’er-techno'},
    {id: 'party', title: 'Festmusik'},
  ]},
];

// The short-term top artists (»Mest spillet« fills with them), as podvoice.music_top_artists answers them.
export const FAKE_TOP_ARTISTS = ['Bon Iver', 'Phoebe Bridgers', 'Agnes Obel', 'Sufjan Stevens'].map((name, index) => ({
  kind: 'artist', uri: `spotify:artist:${String(index + 1).padStart(22, 'A')}`, name, byline: null,
  artwork: `https://i.scdn.co/image/artist${String(index + 1)}`,
}));

// Podcasts (shows) the fake mixed search finds by name.
export const FAKE_SHOWS = ['Bon Iver Sessions', 'Song Exploder'].map((name, index) => ({
  kind: 'show', uri: `spotify:show:${String(index + 1).padStart(22, 'S')}`, name, byline: null,
  artwork: `https://i.scdn.co/image/show${String(index + 1)}`,
}));

// The fake mixed search (kind all): songs whose title or artist match, the artist named exactly as searched first,
// then playlists, albums, artists and podcasts.
export function fakeMixed(query: string) {
  const needle = query.toLocaleLowerCase('da');
  const tracks = FAKE_TRACKS.filter(row => `${row.title} ${row.artist}`.toLocaleLowerCase('da').includes(needle))
    .map((row, index) => ({kind: 'track', uri: row.uri, name: row.title, byline: row.artist,
      artwork: cover(index + 1)}));
  if (!tracks.length) return {top: null, tracks: [], playlists: [], albums: [], artists: [], shows: []};
  const artists = FAKE_TOP_ARTISTS.filter(row => row.name.toLocaleLowerCase('da').includes(needle)
    || tracks.some(track => track.byline === row.name));
  const albums = ['For Emma, Forever Ago', 'Bon Iver, Bon Iver', '22, A Million', 'i,i'].map((name, index) => ({
    kind: 'album', uri: `spotify:album:${String(index + 1).padStart(22, 'L')}`, name, byline: null,
    artwork: cover(index + 4)}));
  const playlists = FAKE_PLAYLISTS.slice(0, 6).map(row => ({kind: 'playlist', uri: row.uri, name: row.name,
    byline: null, artwork: row.artwork}));
  const shows = FAKE_SHOWS.filter(row => row.name.toLocaleLowerCase('da').includes(needle));
  const top = artists.find(row => row.name.toLocaleLowerCase('da') === needle) ?? tracks[0] ?? null;
  return {top, tracks, playlists, albums, artists, shows};
}

// Playlists the fake Spotify search finds: three per query.
export const FAKE_PLAYLISTS = [
  'Rainy Jazz', 'Cozy Acoustic', 'Evening Chill', 'Bon Iver Radio', 'Indie Folk', 'Juletid', 'Dinner Jazz',
  'Jazz Classics', 'Lounge Café',
].map((name, index) => ({name, uri: playlistUri(index + 1), artwork: cover(index + 1)}));

function installFindMusicFake(fake: FakeHass, answer: (response: Record<string, unknown>) => unknown): void {
  const playlist = (row: (typeof FAKE_PLAYLISTS)[number]) =>
    ({kind: 'playlist', uri: row.uri, name: row.name, byline: null, artwork: row.artwork});
  const playlistsFor = (query: string) => {
    const start = Array.from(query, char => char.codePointAt(0) ?? 0).reduce((a, b) => a + b, 0)
      % (FAKE_PLAYLISTS.length - 2);
    return FAKE_PLAYLISTS.slice(start, start + 3).map(playlist);
  };
  fake.handle('podvoice.music_moods', () => answer({ok: true, groups: FAKE_MOODS}));
  fake.handle('podvoice.music_search', data => {
    const theme = FAKE_MOODS.flatMap(group => group.themes).find(row => row.id === data.theme);
    const query = theme ? theme.id : typeof data.query === 'string' ? data.query : '';
    const kind = theme || data.kind === 'playlist' ? 'playlist' : data.kind === 'all' ? 'all' : 'track';
    const base = {kind, query, ...(theme ? {theme: theme.id} : {})};
    if (fakeFindMusic.rateLimited) return answer({ok: false, error: 'rate_limited', ...base, items: []});
    if (kind === 'all') return answer({ok: true, ...base, ...fakeMixed(query)});
    if (theme && fakeFindMusic.themeDelayMs > 0) {
      const delayed = answer({ok: true, ...base, items: playlistsFor(query)});
      return new Promise(resolve => setTimeout(() => { resolve(delayed); }, fakeFindMusic.themeDelayMs));
    }
    if (kind === 'playlist') return answer({ok: true, ...base, items: playlistsFor(query)});
    const needle = query.toLocaleLowerCase('da');
    const items = FAKE_TRACKS.filter(row => `${row.title} ${row.artist}`.toLocaleLowerCase('da').includes(needle))
      .slice(0, 10)
      .map((row, index) => ({kind: 'track', uri: row.uri, name: row.title, byline: row.artist, artwork: cover(index)}));
    return answer({ok: true, ...base, items});
  });
  fake.handle('podvoice.music_recent', () => answer({ok: true,
    ...(fakeFindMusic.stale ? {stale: 'rate_limited'} : {}),
    items: fakeFindMusic.contexts ? fakeRecentContexts() : []}));
  fake.handle('podvoice.music_top_artists', () => answer({ok: true, items: FAKE_TOP_ARTISTS}));
  fake.handle('podvoice.music_collection', data => answer({
    ok: true, uri: data.uri, offset: data.offset, total: FAKE_TRACKS.length, next_offset: null,
    items: FAKE_TRACKS.map(row => ({kind: 'track', uri: row.uri, name: row.title, byline: row.artist, artwork: null})),
  }));
  fake.handle('podvoice.music_playlists', () => answer({ok: true,
    ...(fakeFindMusic.stale ? {stale: 'rate_limited'} : {}),
    items: fakeFindMusic.playlists ? FAKE_OWN_PLAYLISTS : []}));
  fake.handle('podvoice.music_picks', () => {
    if (fakeFindMusic.addon === 'down') return answer({ok: false, error: 'addon_unavailable', shelves: []});
    if (fakeFindMusic.addon !== 'up')
      return answer({ok: false, error: fakeFindMusic.addon, shelves: []});
    return answer({ok: true, ...(fakeFindMusic.stale ? {stale: 'rate_limited'} : {}), shelves: [
      {id: 'ai_moment', title: 'Hygge i regnvejret', why: 'Fordi det regner og det er torsdag aften.',
        line: 'Regnvejr og torsdag aften',
        items: FAKE_PLAYLISTS.map((row, index) => ({...playlist(row), idea: index % 4}))},
      {id: 'ai_artist', title: 'Fordi I hører Bon Iver', why: 'Fordi I hører meget Bon Iver.',
        items: FAKE_PLAYLISTS.slice(3, 5).map(playlist)},
      {id: 'ai_daypart', title: 'Køkkenhygge', why: 'Fordi det er aften.',
        items: [...FAKE_PLAYLISTS.slice(0, 1), ...FAKE_PLAYLISTS.slice(6, 9)].map(playlist)},
      {id: 'ai_season', title: 'Vinterro', why: 'Fordi der er 35 dage til jul.',
        items: FAKE_PLAYLISTS.slice(5, 6).map(playlist)},
    ]});
  });
}

const ROOMS = [
  {id: 'kitchen', name: 'Køkkenalrum', entity_id: 'media_player.kokkenalrum'},
  {id: 'living', name: 'Stue', entity_id: 'media_player.stue'},
];

const MEDIA_KEYS = ['media_title', 'media_artist', 'media_content_id', 'podconnect_source', 'entity_picture'] as const;
const cleared = Object.fromEntries(MEDIA_KEYS.map(key => [key, undefined]));

export function installMusicFake(fake: FakeHass): void {
  const radio = {state: 'idle', station: null as string | null, target: null as string | null};
  const later = (effect: () => void) => {
    if (fake.mode !== 'silent') setTimeout(effect, DELAY_MS);
  };
  const state = (entityId: unknown) => (typeof entityId === 'string' ? fake.hass.states[entityId] : undefined);
  const play = (entityId: string, track: {title: string; artist: string; uri: string}) => {
    fake.patch(entityId, 'playing', {media_title: track.title, media_artist: track.artist,
      media_content_id: track.uri, podconnect_source: 'spotify'});
  };
  const answer = (response: Record<string, unknown>) => ({response});
  const queues = new Map<string, {title: string; tracks: typeof FAKE_TRACKS}>();

  fake.handle('podvoice.music_queue', data => {
    const room = state(data.entity_id);
    const empty = (status: string) => answer({ok: true, status, items: [], selectable: false});
    if (!room || !['playing', 'paused'].includes(room.state) || !room.attributes.media_title) return empty('idle');
    if (room.attributes.podconnect_account === 'other') return empty('other_account');
    if (room.attributes.podconnect_source === 'radio') return empty('radio');
    // Like PodConnect: after a row was played, what follows it is the queue (the rows above it have left).
    const kept = queues.get(String(data.entity_id));
    const rest = kept?.title === room.attributes.media_title ? kept.tracks
      : FAKE_TRACKS.filter(track => track.title !== room.attributes.media_title);
    const items = rest.map((track, index) => ({
      id: track.id, title: track.title, artist: track.artist, artwork: null, uri: track.uri, order: index + 1}));
    return answer({ok: true, status: items.length ? 'ready' : 'empty', items, selectable: true});
  });

  fake.handle('podvoice.music_queue_play', data => {
    const track = FAKE_TRACKS.find(row => row.id === data.option_id && row.uri === data.uri);
    const entityId = data.entity_id;
    if (!track || typeof entityId !== 'string')
      return answer({ok: false, outcome: 'rejected', reason: 'queue_changed'});
    const shown = queues.get(entityId)?.tracks ?? FAKE_TRACKS.filter(row =>
      row.title !== state(entityId)?.attributes.media_title);
    queues.set(entityId, {title: track.title, tracks: shown.slice(shown.indexOf(track) + 1)});
    later(() => {
      play(entityId, track);
    });
    return answer({ok: true, outcome: 'accepted'});
  });

  fake.handle('podvoice.music_move', data => {
    const source = data.entity_id, target = data.target_entity_id;
    const from = state(source);
    if (!from || !state(target) || typeof source !== 'string' || typeof target !== 'string')
      return answer({ok: false, outcome: 'rejected', reason: 'not_podconnect'});
    if (from.attributes.podconnect_account === 'other')
      return answer({ok: false, outcome: 'rejected', reason: 'other_account'});
    later(() => {
      const moved = Object.fromEntries(MEDIA_KEYS.map(key => [key, from.attributes[key]]));
      fake.patch(target, from.state, {...moved, podconnect_source: from.attributes.podconnect_source ?? 'spotify'});
      fake.patch(source, 'idle', cleared);
    });
    return answer({ok: true, outcome: 'accepted'});
  });

  fake.handle('media_player.play_media', (data, entityId) => {
    if (entityId && fakeSpeakers.failStart.has(entityId))
      throw Object.assign(new Error('r7: start failed'), {code: 'home_assistant_error'});
    // A playlist starts with its first track, as PodConnect reports it.
    const playlist = FAKE_PLAYLISTS.some(row => row.uri === data.media_content_id);
    const track = playlist ? FAKE_TRACKS[0] : FAKE_TRACKS.find(row => row.uri === data.media_content_id);
    if (entityId && track) {
      later(() => {
        play(entityId, track);
      });
    }
    return {context: {id: 'play-media'}};
  });

  const tracks = FAKE_TRACKS.map(track => ({name: track.title, artist: track.artist, uri: track.uri}));
  fake.handle('podvoice.music_shelf', data =>
    answer({ok: true, tracks: data.shelf === 'recently_played' ? [...tracks].reverse() : tracks}));
  installFindMusicFake(fake, answer);
  fake.handle('podvoice.speaker_rooms', () =>
    answer({ok: true, speakers: fakeSpeakerRooms.speakers, errors: []}));

  const radioState = () => {
    const playing = radio.state === 'playing';
    return {
      ok: true, available: true, enabled: true, blocked: [], state: radio.state, station_id: radio.station,
      target_id: radio.target, source_kind: playing ? 'radio' : 'none', volume_percent: null,
      actions: playing ? ['start', 'stop', 'move'] : ['start'], stations: FAKE_STATIONS,
      // Speakers names a target after its speaker (Green: »Køkkenalrum HomePod«); the wall says the room.
      targets: ROOMS.map((room, index) => ({id: room.id, name: `${room.name} HomePod`,
        available: !fakeSpeakers.notReady.has(room.entity_id), selectable: true, default: index === 0,
        entity_id: room.entity_id})),
    };
  };
  fake.handle('podvoice.radio_state', () => answer(radioState()));
  // The integration's push (radio_live.py): the state at once, and again after each command's effect.
  fake.subscribers.set('podvoice/radio_subscribe', radioState);
  fake.handle('podvoice.radio_command', data => {
    const room = ROOMS.find(row => row.id === data.target_id);
    const current = ROOMS.find(row => row.id === radio.target);
    if (data.action === 'start' || data.action === 'move') {
      if (!room) return answer({ok: false, outcome: 'rejected', reason: 'destination'});
      const station = data.action === 'start' ? String(data.station_id) : radio.station;
      later(() => {
        if (current && current !== room) fake.patch(current.entity_id, 'idle', cleared);
        Object.assign(radio, {state: 'playing', station, target: room.id});
        fake.patch(room.entity_id, 'playing', {...cleared, podconnect_source: 'radio', media_title: 'Radio'});
        fake.pushAll('podvoice/radio_subscribe');
      });
      return answer({ok: true, outcome: 'accepted'});
    }
    if (data.action === 'stop') {
      if (radio.state !== 'playing') return answer({ok: false, outcome: 'rejected', reason: 'not_playing'});
      later(() => {
        // Speakers forgets the station and the speaker at a stop (podconnect radio.go setStoppedLocked).
        Object.assign(radio, {state: 'stopped', station: null, target: null});
        if (current) fake.patch(current.entity_id, 'idle', cleared);
        fake.pushAll('podvoice/radio_subscribe');
      });
      return answer({ok: true, outcome: 'accepted'});
    }
    return answer({ok: false, outcome: 'rejected', reason: 'not_offered'});
  });
}
