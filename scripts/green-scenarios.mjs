// The audio regression scenarios G1–G16 (the audio architecture's §5) for scripts/green-check.mjs --sound --scenarios.
//
// House rules, enforced here and not left to the reader: sound only 08–18 Europe/Copenhagen, only Køkkenalrum,
// volume ≤ 10 % (a guard reads the kitchen every second and pauses at once above it), and a room that already plays
// for the family is never touched (the scenarios are skipped and reported). The other rooms (Karla's r7, Viggo's r6)
// never get PCM: the session is only moved there while paused, and the silent proof is read from Speakers' state.
// Physical sound in r6/r7 is the owner's own test (»afventer ejer«).
//
// Evidence per scenario: Home Assistant's state, PodConnect's /api/rooms (through HA ingress; the room plays when its
// HomePod is the selected output, OwnTone plays and the track position advances), the Speakers/OwnTone log lines in
// the scenario's window (no 409 storm, no »sufficient data« starve) and the time to sound.

import {newLogLines, occupiedRooms, soundAllowed} from './green-check-lib.mjs';
import {
  MAX_VOLUME, START_VOLUME, audioLogFindings, familyRooms, longPauseMinutes, quotaMinutes, quotaState,
  interruptedResume, outputsPresent, radioReturnTrack, restartKitchen, retainedPause, roomSounding, scenarioDetail,
  silentMoveState, silentProof, soundEvidence, soundMinutesLeft, splitRooms, spotifyOutput, tooLoud, volumeHeld,
} from './green-scenarios-lib.mjs';

const STORIES = 'lyd §5';
const KITCHEN = /Køkkenalrum/i;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

class Stop extends Error {}

// PodConnect Speakers' own API through Home Assistant's ingress (the add-on is not on the LAN): an ingress session
// cookie from Supervisor, renewed every few minutes and after a restart.
function podconnectApi(base, supervisor, slug) {
  let session = null;
  let root = null;
  let opened = 0;
  const open = async () => {
    const info = await supervisor(`/addons/${slug}/info`);
    session = (await supervisor('/ingress/session', 'post')).session;
    root = base + String(info.ingress_url || '').replace(/\/$/, '');
    opened = Date.now();
  };
  const call = async (method, route, body) => {
    if (!session || Date.now() - opened > 4 * 60000) await open();
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(root + route, {
        method,
        headers: {Cookie: `ingress_session=${session}`, ...(body ? {'Content-Type': 'application/json'} : {})},
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10000),
      });
      if (method === 'GET' && [401, 403].includes(response.status) && attempt === 0) {
        await open();
        continue;
      }
      const text = await response.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {}
      return {status: response.status, json};
    }
  };
  const read = async route => {
    const {status, json} = await call('GET', route);
    if (status !== 200 || !json) throw new Error(`Speakers ${route} gav ${status}`);
    return json;
  };
  return {
    rooms: async () => (await read('/api/rooms')).rooms || [],
    state: () => read('/api/state'),
    aliases: () => read('/api/room-switch'),
    engine: async () => (await read('/api/start-volume/identity')).engine_device_id,
  };
}

export async function runScenarios(env) {
  const {check, ha, args, supervisor, base, addons, kitchenEntity, otherEntities, panel} = env;
  const record = (id, status, detail = '') => check.record(`scenarie ${id}`, STORIES, status, detail);
  const ALL = ['G1 play', 'G2 pause', 'G3 resume kort', 'G11 volumen', 'G10 hurtige tryk', 'G7 kø-tryk',
    'G5 radio → Spotify', 'G6 Spotify → radio → Spotify', 'G12 kvote', 'G13 sult-injektion',
    'G4 resume efter lang pause', 'G14 flyt pauset session', 'G15 flyt spillende session', 'G9 genstart',
    'G16 rum efter genstart', 'G8 transfer fra appen'];
  const skipAll = reason => ALL.forEach(id => record(id, 'sprunget', reason));

  if (!soundAllowed()) return skipAll('lyd er kun tilladt kl. 08–18');
  const speakers = addons.find(([name]) => /podconnect|speakers/i.test(name))?.[1];
  if (!speakers || !kitchenEntity) return skipAll('PodConnect Speakers eller Køkkenalrum-afspilleren mangler i HA');
  const pc = podconnectApi(base, supervisor, speakers.slug);
  let rows;
  try {
    rows = await pc.rooms();
  } catch (error) {
    return skipAll(`PodConnects /api/rooms kunne ikke læses (${error.message})`);
  }
  const {kitchen, targets} = splitRooms(rows);
  if (!kitchen) return skipAll('Køkkenalrum findes ikke i PodConnects /api/rooms');
  const family = familyRooms(rows, kitchen.id);
  const checkRooms = async (ownKitchen = null) => {
    const states = await Promise.all([kitchenEntity, ...otherEntities].map(id => ha.state(id)));
    const busy = occupiedRooms(states, ownKitchen);
    if (busy.length || !soundAllowed()) throw new Stop('optaget, ukendt rum eller uden for lydvinduet');
  };
  try {
    await checkRooms();
  } catch (error) {
    return skipAll(error.message);
  }
  if (family.length) return skipAll(`${family.join(', ')} spiller for familien; rører intet`);
  if (roomSounding(kitchen))
    return skipAll('Køkkenalrum spiller allerede for familien; rører den ikke');
  const quota = quotaState(await podconnectStates(ha, env));
  if (quota.limited) return skipAll(`Spotify-kvoten er brugt (til ${quota.until || 'ukendt'}); bruger den ikke`);

  // ---------- Guard: the house rules, checked every second while the scenarios run ----------
  let violation = null;
  let awaitingG4 = false; // After a confirmed pause we own no sound until our next explicit tap.
  let moved = false; // the paused session is parked on a silent room (G14–G16)
  const emergencyPause = async entities => {
    for (const entity of entities)
      await ha.service('media_player', 'media_pause', {entity_id: entity}).catch(() => {});
  };
  const watch = async () => {
    if (violation) return;
    const duringPause = awaitingG4;
    if (!soundAllowed()) violation = 'klokken blev 18; stopper';
    const state = await ha.state(kitchenEntity).catch(() => null);
    let now = null;
    try {
      now = await pc.rooms();
    } catch {} // Speakers restarting (G9): HA's state still guards the volume
    const kitchenRow = now?.find(row => row.id === kitchen.id);
    if (duringPause && awaitingG4 && (roomSounding(kitchenRow) || ['playing', 'buffering', 'connecting'].includes(state?.state))) {
      violation = 'Køkkenalrum begyndte at spille under pausen; rører ikke familiens afspilning';
      return;
    }
    if (!violation && (tooLoud(state) || tooLoud(kitchenRow))) {
      const level = state?.attributes?.volume_level;
      violation = `lydstyrken var over ${MAX_VOLUME * 100} % (${Math.round((level ?? 0) * 100)} %); sat på pause`;
    }
    const sounding = (now || []).filter(row => row.id !== kitchen.id && roomSounding(row));
    if (!violation && sounding.length) {
      const names = sounding.map(row => row.name || row.id).join(', ');
      // Our own parked session sounding in a child's room is paused at once; music the family started is not ours.
      const parked = moved && sounding.find(row => row.id === moved && row.source === 'spotify');
      const entity = parked && env.roomEntity(parked.id);
      violation = entity ? `lyd i ${names} efter flytningen; stopper egen prøve`
        : `${names} begyndte at spille for familien; stopper uden at røre det`;
      if (entity) await emergencyPause([entity]);
    }
    if (violation && !awaitingG4 && !/familien/.test(violation)) await emergencyPause([kitchenEntity]);
  };
  let watching = true;
  const watcher = (async () => {
    while (watching) {
      await watch().catch(() => {});
      await sleep(1000);
    }
  })();
  const wait = async ms => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (violation) throw new Stop(violation);
      await sleep(Math.min(500, end - Date.now()));
    }
    if (violation) throw new Stop(violation);
  };

  // ---------- Evidence ----------
  const kitchenRow = async () => (await pc.rooms()).find(row => row.id === kitchen.id) || null;
  const playbackSample = async () => {
    const row = await kitchenRow().catch(() => null);
    const state = row?.source === 'spotify' ? await pc.state().catch(() => null) : null;
    return {at: Date.now(), row, state};
  };
  const volumes = (samples, wish) => volumeHeld(samples.map(({row}) => row?.volume ?? -1), wish,
    samples.map(sample => spotifyOutput(sample) ? sample.state.volume : -1));
  // Sound in Køkkenalrum within `limit` ms of `since` (samples continue a little longer to see the position move).
  const sound = async (limit, since = Date.now(), accept = row => row.source === 'spotify') => {
    const samples = [];
    while (Date.now() - since < limit + 3000) {
      const sample = await playbackSample();
      samples.push(sample.row && accept(sample.row) ? sample : {at: sample.at, row: null});
      const evidence = soundEvidence(samples, {since});
      if (evidence.ok) return {...evidence, inTime: evidence.ms <= limit,
        samples: samples.filter(sample => sample.at >= since + evidence.ms)};
      await wait(400);
    }
    return {ok: false, inTime: false, ms: null, row: samples.at(-1)?.row ?? null};
  };
  const silent = async (limit, since = Date.now()) => {
    while (Date.now() - since < limit + 4000) {
      const row = await kitchenRow().catch(() => null);
      if (row && !roomSounding(row)) return {ok: true, ms: Date.now() - since, row};
      await wait(200);
    }
    return {ok: false, ms: null};
  };
  const haPlaying = async (expected, timeout = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (((await ha.state(kitchenEntity)).state === 'playing') === expected) return true;
      await wait(300);
    }
    return false;
  };
  const quiet = () => ha.service('media_player', 'volume_set', {entity_id: kitchenEntity, volume_level: START_VOLUME})
    .catch(() => check.ownLogLines.push(/volume failed|Native route unavailable/i));
  const addonLog = () => ha.get(`/api/hassio/addons/${speakers.slug}/logs`).then(String).catch(() => '');
  const ms = value => (value == null ? '–' : `${(value / 1000).toFixed(1)} s`);
  const evidenceLine = (evidence, limit) => evidence.ok
    ? `lyd efter ${ms(evidence.ms)}${evidence.advancedMs ? `, position +${ms(evidence.advancedMs)}` : ''}`
      + (evidence.inTime ? '' : ` (over ${ms(limit)})`)
    : `ingen lyd-evidens inden ${ms(limit)}`;
  const soundProblems = (evidence, limit) => (evidence.ok && evidence.inTime ? [] : [evidenceLine(evidence, limit)]);

  // ---------- Runner ----------
  let stopped = null;
  const shared = {};
  const scenario = async (id, body) => {
    if (stopped) return record(id, 'sprunget', stopped);
    const before = await addonLog();
    try {
      if (violation) throw new Stop(violation);
      await checkRooms(kitchenEntity);
      const out = (await body()) || {};
      if (out.status && out.status !== 'ok' && out.status !== 'fejl') return record(id, out.status, out.detail);
      const lines = newLogLines(before, await addonLog());
      const logs = audioLogFindings(lines);
      const problems = [...(out.problems || []), ...(out.logRules === false ? [] : logs.problems),
        ...(out.logCheck ? out.logCheck(logs.counts) : [])];
      if (problems.length) await check.shot(`scenarie-${id.split(' ')[0]}`);
      record(id, problems.length ? 'fejl' : 'ok', scenarioDetail([...problems, ...(out.notes || [])]));
    } catch (error) {
      await check.shot(`scenarie-${id.split(' ')[0]}`);
      if (error instanceof Stop || /^G(4|1[456]) /.test(id)) stopped = error.message;
      record(id, 'fejl', String(error.message || error).split('\n')[0]);
    }
  };

  const tapFind = async (nth = 0, confirmStart = null) => {
    const tiles = await panel.openFind();
    if (confirmStart) await confirmStart(); // G16 already verified 8 %. Check again immediately before tapping.
    else await quiet();
    const since = Date.now();
    await tiles.nth(nth).tap();
    return since;
  };
  const tapTransport = async label => {
    await panel.openPlayer();
    const since = Date.now();
    await panel.transport(label).tap();
    return since;
  };
  const station = async pattern => {
    await panel.home();
    await panel.frame().locator('#home-radio').tap();
    const all = panel.frame().locator('#radio-view [data-station]:not([disabled])');
    await all.first().waitFor({state: 'visible', timeout: 5000});
    const labels = await all.evaluateAll(nodes =>
      nodes.map(n => `${n.dataset.station} ${n.getAttribute('aria-label')}`));
    const index = Math.max(0, labels.findIndex(label => pattern.test(label)));
    if (!/Afspil på Køkkenalrum/i.test(labels[index] || '')) throw new Error(`radioen peger ikke på Køkkenalrum (${labels[index] || 'ingen station'}); intet trykket`);
    await quiet();
    const since = Date.now();
    await all.nth(index).tap();
    return {since, label: labels[index]};
  };
  const radio = async (limit, since) => {
    const ok = await sound(limit, since, row => row.source === 'radio');
    const state = await ha.state(kitchenEntity);
    return {...ok, ha: state.attributes?.podconnect_source};
  };
  const pauseKitchen = async () => {
    await ha.service('media_player', 'media_pause', {entity_id: kitchenEntity}).catch(() => {});
    return silent(4000);
  };
  // Move the paused session to a room without ever playing, and read the silent proof three times over ~3 s.
  const control = async (service, data) => (await ha.post(
    `/api/services/podconnect/${service}?return_response`, data)).service_response;
  const moveIdle = async roomId => {
    const from = moved || kitchen.id;
    if (!(await haPlaying(false))) throw new Stop('HA har endnu ikke bekræftet pause');
    const target = rows.find(r => r.id === roomId);
    if (roomId !== kitchen.id && !env.roomEntity(roomId)) throw new Stop('ingen entydig højttaler i HA');
    const inspect = async () => {
      await checkRooms();
      const [now, engine, aliases] = await Promise.all([pc.rooms(), pc.state(), pc.aliases()]);
      const mode = silentMoveState(rows, now, engine, aliases, from, roomId);
      if (!outputsPresent(rows, engine) || !outputsPresent(now, engine)) throw new Stop('HomePod mangler inden rumskift');
      if (violation || mode !== 'paused')
        throw new Stop('intet sikkert rumskift; kontroller pause, session og rum');
      return {mode, binding: aliases.binding, track: now.find(r => r.id === from).track?.uri};
    };
    const {mode, binding, track} = await inspect();
    {
      // Never use a generic transfer: an external Spotify source could begin playing on the target.
      const identity = {config_entry_id: env.entryId, kind: 'spotify_device', target_id: await pc.engine(),
        room_id: roomId, homepod_id: target.homepod_id};
      if (!identity.config_entry_id || !identity.target_id) throw new Stop('mangler konto eller motor');
      let offer;
      for (let n = 0; n < 12; n++) {
        const source = await ha.state(from === kitchen.id ? kitchenEntity : env.roomEntity(from));
        if (source.state === 'paused' && source.attributes.podconnect_account === 'own') {
          offer = await control('get_room_move_controls', identity);
          if (offer?.status === 'ready') break;
        }
        await wait(1000);
      }
      const {owner_epoch, next_command_sequence: command_sequence, move_offer} = offer || {};
      if (!offer?.actions?.includes('move_existing_session') || !Number.isSafeInteger(command_sequence) ||
          !(move_offer?.session_volume_percent >= 0 && move_offer.session_volume_percent <= MAX_VOLUME * 100))
        throw new Stop('ingen godkendt pauset flytning ved sikker lydstyrke');
      const request = {...identity, owner_epoch, command_sequence, move_offer, action: 'move_existing_session',
        args: {}, expected_poll_sequence: offer.poll_sequence, request_id: `${owner_epoch}:${command_sequence}`};
      const staged = await control('prepare_room_move_playback', request);
      if (staged?.state !== 'staged') throw new Stop('flytningen kunne ikke forberedes');
      let commit = false;
      try {
        const last = await inspect();
        if (last.mode !== mode || last.track !== track || last.binding.incarnation !== binding.incarnation ||
            last.binding.registry !== binding.registry) throw new Stop('session skiftede under forberedelsen');
        commit = true;
        const reply = await control('move_room_playback', request);
        if (!reply?.accepted_room_move || reply.outcome !== 'accepted')
          throw new Stop('flytning ikke bekræftet; ingen gentagelse');
      } finally {
        if (!commit) await control('cancel_room_move_preparation', {config_entry_id: env.entryId,
          command_sequence, owner_epoch, request_id: request.request_id, offer_id: move_offer.offer_id,
          binding_id: move_offer.binding_id});
      }
    }
    moved = roomId === kitchen.id ? false : roomId;
    const problems = [];
    let proof = null;
    for (let n = 0; n < 3; n++) {
      await wait(1000);
      const [now, {devices}, aliases] = await Promise.all([pc.rooms(), pc.state(), pc.aliases()]);
      proof = silentProof({rows: now, devices, binding: aliases.binding, targetId: roomId});
      const exact = devices.filter(d => d.selected);
      if (exact.length !== 1 || exact[0].id !== target.homepod_id)
        proof.problems.push('HomePod-id ikke bekræftet');
      if (!now.some(r => r.id === roomId && r.state === 'paused' && r.track?.uri === track))
        proof.problems.push('det pausede nummer fulgte ikke med');
      if (!proof.safe) {
        await watch();
        throw new Stop(`${roomId}: ${proof.problems.join('; ')}; prøven standset`);
      }
    }
    if (proof.problems.length) throw new Stop(`${roomId}: ${proof.problems.join('; ')}`);
    return {ok: true, problems, pipeMeasured: proof.pipeMeasured};
  };

  try {
    await quiet();

    await scenario('G1 play', async () => {
      const since = await tapFind(0);
      // Observe the UI concurrently: waiting for the advancing track first would distort the UI deadline.
      const uiPlaying = panel.frame().waitForFunction(
        () => document.querySelector('aside[aria-label="Rummets musik"] article')
          ?.getAttribute('data-player-state') === 'playing', null, {timeout: 4000},
      ).then(() => Date.now() - since, () => null);
      const [evidence, ui] = await Promise.all([sound(3000, since), uiPlaying]);
      return {
        problems: [
          ...soundProblems(evidence, 3000),
          ...(evidence.ok ? volumes(evidence.samples, START_VOLUME * 100) : []),
          ...(ui != null && ui <= 2000 ? [] : [`PodView viste ikke playing inden 2 s (${ms(ui)})`]),
        ],
        notes: [evidenceLine(evidence, 3000), `PodView ${ms(ui)}`],
      };
    });

    await scenario('G2 pause', async () => {
      shared.paused = await kitchenRow();
      const since = await tapTransport('Pause');
      const quietNow = await silent(1000, since);
      const haPaused = await haPlaying(false);
      return {
        problems: [
          ...(quietNow.ok && quietNow.ms <= 1000 ? [] : [`rummet var ikke stille inden 1 s (${ms(quietNow.ms)})`]),
          ...(haPaused ? [] : ['HA viste stadig playing efter 4 s']),
        ],
        logCheck: counts => (counts.pauseError ? [`»Error pausing« i loggen (${counts.pauseError})`] : []),
        notes: [`stille efter ${ms(quietNow.ms)}`, 'OwnTone-tilstanden læses som /api/rooms (playing=false)'],
      };
    });

    await scenario('G3 resume kort', async () => {
      await wait(10000);
      const since = await tapTransport('Afspil');
      const evidence = await sound(3000, since);
      const before = shared.paused?.track;
      const after = evidence.row?.track;
      const drift = before && after ? Math.abs((after.position_ms ?? 0) - (before.position_ms ?? 0)) : null;
      return {
        problems: [
          ...soundProblems(evidence, 3000),
          ...(before && after && before.uri !== after.uri ? [`andet nummer efter resume (${after.title})`] : []),
          ...(drift != null && drift > 2000 + (evidence.ms ?? 0) ? [`position flyttet ${ms(drift)}`] : []),
        ],
        notes: [evidenceLine(evidence, 3000)],
      };
    });

    await scenario('G11 volumen', async () => {
      // Three wishes in a row; the last one (6 %) wins and holds over a track change.
      const wishes = [0.09, 0.07, 0.06].map((level, n) => sleep(n * 150).then(() =>
        ha.service('media_player', 'volume_set', {entity_id: kitchenEntity, volume_level: level})));
      await Promise.allSettled(wishes);
      await wait(3000);
      const samples = [];
      const sampleFor = async seconds => {
        for (let n = 0; n < seconds * 2; n++) {
          samples.push(await playbackSample());
          await wait(500);
        }
      };
      await sampleFor(3);
      await ha.service('media_player', 'media_next_track', {entity_id: kitchenEntity});
      await sampleFor(10);
      const state = await ha.state(kitchenEntity);
      const haLevel = Math.round((state.attributes?.volume_level ?? -1) * 100);
      return {
        problems: [...volumes(samples, 6), ...(Math.abs(haLevel - 6) > 1 ? [`HA viser ${haLevel} %`] : [])],
        notes: [`${samples.length} prøver, radio-skiftet dækkes af G6`],
      };
    });

    await scenario('G10 hurtige tryk', async () => {
      const before = (await kitchenRow())?.track?.uri;
      const order = ['media_play', 'media_pause', 'media_play', 'media_next_track', 'media_next_track'];
      const since = Date.now();
      const sent = order.map((service, n) => sleep(n * 600).then(() =>
        ha.service('media_player', service, {entity_id: kitchenEntity})));
      const outcomes = await Promise.allSettled(sent);
      const refused = outcomes.filter(o => o.status === 'rejected').length;
      const evidence = await sound(6000, Date.now(), row => row.source === 'spotify' && row.track?.uri !== before);
      const haNow = await haPlaying(true);
      return {
        problems: [
          ...(evidence.ok ? [] : ['slut-tilstanden var ikke playing på et nyt nummer']),
          ...(haNow ? [] : ['HA viser ikke playing til sidst']),
        ],
        notes: [`5 tryk på ${ms(Date.now() - since)}`, refused ? `${refused} kommandoer afvist` : 'ingen afvist'],
      };
    });

    await scenario('G7 kø-tryk', async () => {
      if (!(await panel.openQueue())) return {problems: ['køen kunne ikke åbnes fra afspilleren']};
      const rows = panel.frame().locator('#queue button[data-current="false"]:not([disabled])');
      await rows.first().waitFor({state: 'visible', timeout: 15000}).catch(() => {});
      const count = await rows.count();
      if (!count) return {problems: ['køen viser ingen kommende rækker']};
      const pick = rows.nth(Math.min(2, count - 1));
      const label = (await pick.getAttribute('aria-label')) || '';
      const before = (await kitchenRow())?.track?.uri;
      await quiet();
      const since = Date.now();
      await pick.tap();
      const evidence = await sound(3000, since, row => row.source === 'spotify' && row.track?.uri !== before);
      const title = evidence.row?.track?.title || '';
      await rows.first().waitFor({state: 'visible', timeout: 15000}).catch(() => {});
      const after = await rows.count();
      return {
        problems: [
          ...soundProblems(evidence, 3000),
          ...(title && !label.includes(title) ? [`spiller »${title}«, trykket var »${label}«`] : []),
          ...(after ? [] : ['køen viser ingen kommende række efter trykket']),
        ],
        notes: [`række ${Math.min(3, count)}`, evidenceLine(evidence, 3000), 'skyens kontekst læses fra loggen'],
      };
    });

    await scenario('G5 radio → Spotify', async () => {
      const p3 = await station(/\bp3\b/i);
      const onAir = await radio(8000, p3.since);
      if (!onAir.ok) return {problems: [`radioen (${p3.label}) spillede ikke inden 8 s`]};
      const since = await tapFind(0);
      const evidence = await sound(4000, since, row => row.source === 'spotify');
      return {
        problems: soundProblems(evidence, 4000),
        logCheck: counts =>
          (counts.rtspClosed > 1 ? [`»closed RTSP« ${counts.rtspClosed} gange (reconnect-løkke)`] : []),
        notes: [`radio efter ${ms(onAir.ms)}`, `Spotify ${evidenceLine(evidence, 4000)}`],
      };
    });

    await scenario('G6 Spotify → radio → Spotify', async () => {
      const before = await kitchenRow();
      const track = radioReturnTrack(before);
      if (!track) return {problems: ['ingen bekræftet Spotify-sang før radio']};
      const p1 = await station(/\bp1\b/i);
      const onAir = await radio(8000, p1.since);
      if (!onAir.ok) return {problems: [`radioen (${p1.label}) spillede ikke inden 8 s`]};
      const since = Date.now();
      await ha.service('media_player', 'play_media', {entity_id: kitchenEntity, ...track});
      const evidence = await sound(4000, since, row => row.source === 'spotify');
      const after = evidence.row;
      return {
        problems: [
          ...soundProblems(evidence, 4000),
          ...(after && before?.track && after.track?.uri !== before.track.uri
            ? [`Spotify fortsatte ikke samme nummer (${after.track?.title})`] : []),
          ...(after && before && Math.abs((after.volume ?? -1) - (before.volume ?? -1)) > 1
            ? [`lydstyrken ${before.volume} % → ${after.volume} %`] : []),
        ],
        notes: [`radio efter ${ms(onAir.ms)}`, `tilbage via HA play_media: ${evidenceLine(evidence, 4000)}`],
      };
    });

    await scenario('G12 kvote', async () => {
      const minutes = quotaMinutes(args);
      if (soundMinutesLeft() < minutes + 5) return {status: 'sprunget', detail: `for tæt på kl. 18 til ${minutes} min`};
      if (!(await panel.openQueue())) return {problems: ['køen kunne ikke åbnes']};
      const started = Date.now() / 1000;
      const seen = [];
      for (let n = 0; n < minutes * 2; n++) {
        await wait(30000);
        seen.push(quotaState(await podconnectStates(ha, env)));
        if (!roomSounding(await kitchenRow())) return {problems: ['musikken stoppede under kvote-vinduet']};
      }
      const log = await env.systemLog().catch(() => []);
      const limits = log.filter(entry => entry.timestamp >= started &&
        /spotify_rate_limit event=started|\b429\b/.test([].concat(entry.message).join(' ')));
      return {
        problems: [
          ...(seen.some(state => state.limited) ? ['Control blev rate-limited (429) under vinduet'] : []),
          ...(limits.length ? [`${limits.length} rate-limit-linjer i HA-loggen`] : []),
        ],
        notes: [`${minutes} min med køen åben`, 'kald/min udstilles ikke af Control; kun 429/budget-tilstand læst'],
      };
    });

    await scenario('G13 sult-injektion', async () =>
      ({status: 'sprunget', detail: 'Speakers har ingen testkrog til at stoppe go-librespots PCM'}));

    await scenario('G4 resume efter lang pause', async () => {
      const minutes = longPauseMinutes(args);
      if (minutes == null)
        return {status: 'sprunget', detail: 'kør med --long-pause [min] (10 = Speakers\' genindlæsningsgrænse)'};
      if (soundMinutesLeft() < minutes + 5) return {status: 'sprunget', detail: `for tæt på kl. 18 til ${minutes} min`};
      const before = await kitchenRow();
      if (!env.entryId || !radioReturnTrack(before) || before.homepod_id !== kitchen.homepod_id ||
          (await ha.state(kitchenEntity)).attributes?.podconnect_account !== 'own')
        throw new Stop('G4: intet eget Spotify-nummer i Køkkenalrum');
      await tapTransport('Pause');
      if (!(await silent(4000)).ok || !(await haPlaying(false))) throw new Stop('pausen standsede ikke lyden');
      awaitingG4 = true;
      const [paused, old] = await Promise.all([kitchenRow(), pc.aliases()]);
      if (!retainedPause(before, paused, await ha.state(kitchenEntity)) ||
          paused.account_sha256 !== before.account_sha256 || !Number.isSafeInteger(paused.track.position_ms))
        throw new Stop('G4: pausen på det oprindelige nummer er ikke bekræftet');
      await wait(minutes * 60000);
      await panel.openPlayer();
      const inspect = async () => {
        await checkRooms();
        const [now, engine, speaker] = await Promise.all([pc.rooms(), pc.state(), ha.state(kitchenEntity)]);
        if (!outputsPresent(rows, engine) || !outputsPresent(now, engine) || violation || !soundAllowed() ||
            engine.playing !== false || !engine.owntone_up || engine.sound_fault ||
            now.length !== rows.length || !rows.every(r => now.some(v => r.id === v.id && r.homepod_id === v.homepod_id)) ||
            now.some(r => roomSounding(r) || (r.id !== kitchen.id && r.state !== 'idle')))
          throw new Stop('G4: usikker lydprøve eller HomePod mangler før genoptagelse');
        const current = now.find(r => r.id === kitchen.id);
        const selected = engine.devices.filter(d => d.selected);
        if (selected.length !== 1 || selected[0].id !== kitchen.homepod_id || selected[0].needs_auth ||
            speaker.attributes?.volume_level !== START_VOLUME || current.volume !== START_VOLUME * 100 ||
            engine.volume !== START_VOLUME * 100) throw new Stop('G4: køkkenets output ved 8 % er ikke bekræftet');
        if (retainedPause(paused, current, speaker) && current.account_sha256 === paused.account_sha256 &&
            speaker.attributes.media_content_id === paused.track.uri &&
            !current.interrupted && !speaker.attributes.podconnect_interrupted) return null;
        const [fresh, account] = await Promise.all([pc.aliases(),
          control('get_playback_snapshot', {config_entry_id: env.entryId})]);
        const offer = interruptedResume({rooms: rows, now, old, fresh, engine, account, speaker, entryId: env.entryId,
          kitchen, target: targets[0], paused});
        if (!offer || violation || !soundAllowed()) throw new Stop('G4: ingen sikker genoptagelse efter tabt rute');
        return offer;
      };
      const offer = await inspect();
      let since;
      if (offer) {
        const button = panel.frame().locator('aside[aria-label="Rummets musik"] ' +
          'article[data-player-state="idle"][aria-label*="Køkkenalrum" i] [role="group"][aria-label="Fortsæt"]')
          .getByRole('button', {name: offer.label, exact: true});
        await button.waitFor({state: 'visible', timeout: 4000});
        await panel.openPlayer();
        const last = await inspect();
        if (last?.id !== offer.id || last.position !== offer.position || last.label !== offer.label)
          throw new Stop('G4: Fortsæt ændrede sig inden trykket');
        awaitingG4 = false;
        since = Date.now();
        await button.tap({timeout: 1500});
      } else {
        awaitingG4 = false;
        since = await tapTransport('Afspil');
      }
      const evidence = await sound(4000, since);
      const resumed = evidence.row;
      if (evidence.ok) await haPlaying(true);
      const speaker = await ha.state(kitchenEntity);
      const drift = Math.abs(resumed?.track?.position_ms - (offer?.position ?? paused.track.position_ms));
      const problems = [
        ...soundProblems(evidence, 4000),
        ...(!resumed || resumed.homepod_id !== kitchen.homepod_id || resumed.account_sha256 !== paused.account_sha256 ||
          paused.track.uri !== resumed.track?.uri ? ['andet nummer, rum eller konto efter lang pause'] : []),
        ...(!Number.isFinite(drift) || drift > 2000 + evidence.ms ? ['forkert position efter lang pause'] : []),
        ...(speaker.state !== 'playing' || speaker.attributes.podconnect_account !== 'own' ||
          speaker.attributes.media_content_id !== paused.track.uri ? ['Control bekræftede ikke nummeret'] : []),
        ...(offer && (speaker.attributes.podconnect_interrupted || (await kitchenRow())?.interrupted)
          ? ['Fortsæt blev ikke forbrugt'] : []),
        ...(offer && evidence.ok ? volumes(evidence.samples, START_VOLUME * 100) : []),
      ];
      if (problems.length) stopped = 'G4: genoptagelse ikke bekræftet, ingen gentagelse';
      return {
        problems,
        logCheck: counts =>
          (!offer && minutes >= 10 && counts.reload !== 1 ? [`genindlæsning logget ${counts.reload} gange`] : []),
        notes: [`${minutes} min pause`, offer ? 'Fortsæt efter tabt rute' : 'bevaret pause', evidenceLine(evidence, 4000)],
      };
    });

    const silentTargets = targets.filter(row => row.alias !== false);
    await scenario('G14 flyt pauset session', async () => {
      if (!silentTargets.length) return {status: 'sprunget', detail: 'ingen andre rum i /api/rooms'};
      const paused = await pauseKitchen();
      if (!paused.ok) return {problems: ['Køkkenalrum kunne ikke sættes på pause']};
      const position = (await kitchenRow())?.track;
      const problems = [];
      for (const target of silentTargets) problems.push(...(await moveIdle(target.id)).problems);
      const back = await moveIdle(kitchen.id);
      problems.push(...back.problems);
      const since = await tapTransport('Afspil');
      const evidence = await sound(4000, since);
      const after = evidence.row?.track;
      return {
        problems: [
          ...problems,
          ...soundProblems(evidence, 4000),
          ...(position && after && position.uri !== after.uri ? ['andet nummer tilbage i Køkkenalrum'] : []),
        ],
        logCheck: counts => (counts.startFailed ? [`»start failed« i loggen (${counts.startFailed})`] : []),
        notes: [`${silentTargets.map(row => row.id).join(' → ')} → ${kitchen.id}`, 'ingen lyd i de andre rum',
          back.pipeMeasured ? 'pipe-bytes målt' : 'pipe-bytes udstilles ikke (R6); stilhed bevist via /api/rooms'],
      };
    });

    await scenario('G15 flyt spillende session', async () => {
      const target = silentTargets[0];
      if (!target) return {status: 'sprunget', detail: 'ingen andre rum i /api/rooms'};
      if (!roomSounding(await kitchenRow())) return {problems: ['Køkkenalrum spillede ikke før flytningen']};
      // Today's API has no atomic move-and-pause: pause first, then the idle move (desired.playing = false).
      const since = Date.now();
      await ha.service('media_player', 'media_pause', {entity_id: kitchenEntity});
      const stille = await silent(1000, since);
      const out = await moveIdle(target.id);
      const back = await moveIdle(kitchen.id);
      const resume = Date.now();
      await ha.service('media_player', 'media_play', {entity_id: kitchenEntity});
      const evidence = await sound(4000, resume);
      return {
        problems: [
          ...(stille.ok && stille.ms <= 1000 ? [] : [`r0 var ikke stille inden 1 s (${ms(stille.ms)})`]),
          ...out.problems, ...back.problems, ...soundProblems(evidence, 4000),
        ],
        notes: [`${kitchen.id} → ${target.id} → ${kitchen.id} (pause + lydløs flytning)`, evidenceLine(evidence, 4000)],
      };
    });

    await scenario('G9 genstart', async () => {
      if (!roomSounding(await kitchenRow())) {
        await quiet();
        await ha.service('media_player', 'media_play', {entity_id: kitchenEntity});
        if (!(await sound(4000)).ok) return {problems: ['Køkkenalrum spillede ikke før genstarten']};
      }
      shared.catalog = await pc.aliases();
      await checkRooms(kitchenEntity);
      const current = await pc.rooms();
      if (current.length !== rows.length || familyRooms(current, kitchen.id).length
          || !roomSounding(current.find(row => row.id === kitchen.id)) || violation)
        throw new Stop('rummene ændrede sig før genstart; afbryder');
      const beforeRestart = await pc.state();
      if (!outputsPresent(rows, beforeRestart) || !outputsPresent(current, beforeRestart))
        throw new Stop('G9: HomePod mangler før genstart');
      shared.track = current.find(r => r.id === kitchen.id)?.track?.uri;
      await supervisor(`/addons/${speakers.slug}/restart`, 'post');
      shared.restartAccepted = true;
      const restarted = Date.now();
      let alias = null;
      while (Date.now() - restarted < 60000 && !alias) {
        alias = await pc.aliases().then(a => (a.binding?.ready ? Date.now() - restarted : null), () => null);
        if (!alias) await wait(1000);
      }
      await wait(5000);
      const row = await kitchenRow().catch(() => null);
      const haState = (await ha.state(kitchenEntity)).state;
      let outcome;
      const problems = [];
      if (row && roomSounding(row)) {
        const evidence = await sound(4000);
        outcome = `spiller igen (${evidenceLine(evidence, 4000)})`;
        if (!evidence.ok) problems.push('rummet siger playing uden bekræftet output og fremdrift');
      } else {
        outcome = `ærligt stoppet (${row?.state ?? 'ukendt'})`;
        if (haState === 'playing') problems.push('HA viser playing, mens Speakers er stille');
      }
      return {
        problems: [...problems, ...(alias != null && alias <= 20000 ? [] : [`Connect-aliaset ikke klar inden 20 s`])],
        notes: [outcome, `alias klar efter ${ms(alias)}`],
      };
    });

    await scenario('G16 rum efter genstart', async () => {
      if (!shared.restartAccepted) throw new Stop('G16: ingen bekræftet genstart');
      const now = await pc.rooms();
      const problems = [];
      for (const row of now) if (!row.owntone_up || row.output_missing) problems.push(`${row.id} ikke tilgængelig i /api/rooms`);
      for (const entity of [kitchenEntity, ...otherEntities])
        if ((await ha.state(entity)).state === 'unavailable') problems.push(`${entity} er unavailable i HA`);
      problems.push(...(await panel.speakerOptions(now)));
      const target = silentTargets[0];
      if (!target || !shared.catalog?.binding) return {problems: [...problems, 'mangler kataloget fra før G9']};
      if (problems.length) return {problems};
      if (moved || !env.entryId || !env.roomEntity(target.id)) throw new Stop('G16: ukendt rum eller konto');
      const inspect = async () => {
        await checkRooms(kitchenEntity);
        const [fresh, current, engine, speaker, account] = await Promise.all([
          pc.aliases(), pc.rooms(), pc.state(), ha.state(kitchenEntity),
          control('get_playback_snapshot', {config_entry_id: env.entryId}),
        ]);
        if (violation || !soundAllowed()) throw new Stop(violation || 'lydvinduet er slut');
        return restartKitchen({rooms: rows, now: current, old: shared.catalog, fresh, engine, speaker,
          account, entryId: env.entryId, kitchen, target, track: shared.track});
      };
      // An idle alias is only a preference: its acknowledgement can leave OwnTone on the old output.
      // Create a real kitchen session when needed, then move only a proved paused track as in G14.
      const mode = await inspect();
      if (!mode) throw new Stop('G16: rum, konto eller lydstyrke ikke bekræftet efter genstart');
      if (mode === 'idle') {
        const since = await tapFind(0, async () => {
          if (await inspect() !== 'idle') throw new Stop('G16: ændret køkken inden start');
        });
        const evidence = await sound(4000, since);
        if (!evidence.ok || !evidence.inTime || volumes(evidence.samples, START_VOLUME * 100).length ||
            !(await haPlaying(true))) throw new Stop('G16: køkkenstart ved 8 % ikke bekræftet');
        shared.track = evidence.row.track.uri;
      }
      if (mode !== 'paused' && !(await pauseKitchen()).ok) throw new Stop('Køkkenalrum kunne ikke sættes på pause');
      const paused = await kitchenRow();
      if (paused?.state !== 'paused' || !shared.track || paused.track?.uri !== shared.track ||
          !(await haPlaying(false))) throw new Stop('G16: det rigtige nummer er ikke på pause');
      const out = await moveIdle(target.id);
      const back = await moveIdle(kitchen.id);
      return {problems: [...problems, ...out.problems, ...back.problems], notes: [`${now.length} rum`,
        'uændret rumvalg, ny motoridentitet', mode === 'idle' ? 'ny køkkenstart, dernæst pause' : 'bevaret session']};
    });

    await scenario('G8 transfer fra appen', async () => ({
      status: 'manuel',
      detail: 'telefonens Spotify-app → »Køkkenalrum« (≤ 10 %): lyd ≤ 4 s, ingen »could not find track«; '
        + 'tilbage til telefonen stopper HomePod\'en ≤ 2 s',
    }));
    check.record('scenarie G14–G16 fysisk lyd i r6/r7', STORIES, 'afventer ejer',
      'ejeren lytter selv i Karla\'s og Viggo\'s værelser, når det passer familien');
  } finally {
    // Look twice for a late start. Send at most one cleanup pause.
    for (const pause of [0, 4000]) {
      await sleep(pause);
      const row = await kitchenRow().catch(() => null);
      if (!awaitingG4 && row && roomSounding(row)) {
        await ha.service('media_player', 'media_pause', {entity_id: kitchenEntity})
          .catch(() => record('oprydning', 'fejl', 'ukendt udfald; kontrollér Køkkenalrum'));
        break;
      }
    }
    try {
      if (!stopped && !violation && moved) await moveIdle(kitchen.id);
    } catch {
      record('oprydning', 'fejl', 'retur til Køkkenalrum ikke bekræftet');
    }
    watching = false;
    await watcher;
  }
}

// Control's media_player entities (the account and the rooms): their attributes carry the budget state.
async function podconnectStates(ha, env) {
  const ids = new Set(env.podconnectEntities);
  return (await ha.get('/api/states')).filter(state => ids.has(state.entity_id));
}
