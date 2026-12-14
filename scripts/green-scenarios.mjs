// The audio regression scenarios G1–G16 (the audio architecture's §5) for scripts/green-check.mjs --sound --scenarios.
//
// House rules, enforced here and not left to the reader: sound only 08–18 Europe/Copenhagen, only Køkkenalrum,
// volume ≤ 10 % (a guard reads the kitchen every second and pauses at once above it), and a room that already plays
// for the family is never touched (the scenarios are skipped and reported). The other rooms (Frida's r7, Svend's r6)
// never get PCM: the session is only moved there while paused, and the silent proof is read from Speakers' state.
// Physical sound in r6/r7 is the owner's own test (»afventer ejer«).
//
// Evidence per scenario: Home Assistant's state, PodConnect's /api/rooms (through HA ingress; the room plays when its
// HomePod is the selected output, OwnTone plays and the track position advances), the Speakers/OwnTone log lines in
// the scenario's window (no 409 storm, no »sufficient data« starve) and the time to sound.

import {newLogLines, soundAllowed} from './green-check-lib.mjs';
import {
  MAX_VOLUME, START_VOLUME, audioLogFindings, familyRooms, longPauseMinutes, quotaMinutes, quotaState,
  roomSounding, scenarioDetail, silentProof, soundEvidence, soundMinutesLeft, splitRooms, spotifyOutput, tooLoud,
  volumeHeld,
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
      if ([401, 403].includes(response.status) && attempt === 0) {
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
    aliases: () => read('/api/room-switch?idle_only=1'),
    // The engine's alias moves to the room without ever starting playback (idle_only, as Control's move does).
    switchIdle: (roomId, binding) => call('POST', '/api/room-switch', {
      room_id: roomId, expected_incarnation: binding.incarnation, expected_registry: binding.registry, idle_only: true,
    }),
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
  const kitchenState = await ha.state(kitchenEntity);
  if (family.length) return skipAll(`${family.join(', ')} spiller for familien; rører intet`);
  if (roomSounding(kitchen) || kitchenState.state === 'playing')
    return skipAll('Køkkenalrum spiller allerede for familien; rører den ikke');
  const quota = quotaState(await podconnectStates(ha, env));
  if (quota.limited) return skipAll(`Spotify-kvoten er brugt (til ${quota.until || 'ukendt'}); bruger den ikke`);

  // ---------- Guard: the house rules, checked every second while the scenarios run ----------
  let violation = null;
  let moved = false; // the paused session is parked on a silent room (G14–G16)
  const emergencyPause = async entities => {
    for (const entity of entities)
      await ha.service('media_player', 'media_pause', {entity_id: entity}).catch(() => {});
  };
  const watch = async () => {
    if (violation) return;
    if (!soundAllowed()) violation = 'klokken blev 18; stopper';
    const state = await ha.state(kitchenEntity).catch(() => null);
    let now = null;
    try {
      now = await pc.rooms();
    } catch {} // Speakers restarting (G9): HA's state still guards the volume
    const kitchenRow = now?.find(row => row.id === kitchen.id);
    if (!violation && (tooLoud(state) || tooLoud(kitchenRow))) {
      const level = state?.attributes?.volume_level;
      violation = `lydstyrken var over ${MAX_VOLUME * 100} % (${Math.round((level ?? 0) * 100)} %); sat på pause`;
    }
    const sounding = (now || []).filter(row => row.id !== kitchen.id && roomSounding(row));
    if (!violation && sounding.length) {
      const names = sounding.map(row => row.name || row.id).join(', ');
      // Our own parked session sounding in a child's room is paused at once; music the family started is not ours.
      violation = moved ? `lyd i ${names} efter flytningen; sat på pause med det samme`
        : `${names} begyndte at spille for familien; stopper uden at røre det`;
      if (moved) await emergencyPause([kitchenEntity, ...otherEntities]);
    }
    if (violation && !/familien/.test(violation)) await emergencyPause([kitchenEntity]);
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
      if (error instanceof Stop) stopped = error.message;
      record(id, 'fejl', String(error.message || error).split('\n')[0]);
    }
  };

  const tapFind = async (nth = 0) => {
    const tiles = await panel.openFind();
    await quiet();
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
  const moveIdle = async (roomId, binding) => {
    const catalog = binding ? {binding} : await pc.aliases();
    const reply = await pc.switchIdle(roomId, catalog.binding);
    if (roomId !== kitchen.id) moved = true;
    if (reply.status !== 200) return {ok: false, problems: [`/api/room-switch til ${roomId} gav ${reply.status}`]};
    if (roomId === kitchen.id) moved = false;
    const problems = [];
    let proof = null;
    for (let n = 0; n < 3; n++) {
      await wait(1000);
      const [now, {devices}, aliases] = await Promise.all([pc.rooms(), pc.state(), pc.aliases()]);
      proof = silentProof({rows: now, devices, binding: aliases.binding, targetId: roomId});
      if (!proof.safe) {
        await emergencyPause([kitchenEntity, ...otherEntities]);
        throw new Stop(`${roomId}: ${proof.problems.join('; ')}; sat på pause med det samme`);
      }
    }
    problems.push(...proof.problems.map(problem => `${roomId}: ${problem}`));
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
      const p1 = await station(/\bp1\b/i);
      const onAir = await radio(8000, p1.since);
      if (!onAir.ok) return {problems: [`radioen (${p1.label}) spillede ikke inden 8 s`]};
      const since = Date.now();
      await ha.service('media_player', 'media_play', {entity_id: kitchenEntity});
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
        notes: [`radio efter ${ms(onAir.ms)}`, `tilbage via HA media_play: ${evidenceLine(evidence, 4000)}`],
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
      const paused = await kitchenRow();
      await tapTransport('Pause');
      if (!(await silent(4000)).ok) return {problems: ['pausen standsede ikke lyden']};
      await wait(minutes * 60000);
      const since = await tapTransport('Afspil');
      const evidence = await sound(4000, since);
      return {
        problems: [
          ...soundProblems(evidence, 4000),
          ...(paused?.track && evidence.row?.track && paused.track.uri !== evidence.row.track.uri
            ? ['andet nummer efter lang pause'] : []),
        ],
        logCheck: counts =>
          (minutes >= 10 && counts.reload !== 1 ? [`genindlæsning logget ${counts.reload} gange`] : []),
        notes: [`${minutes} min pause`, evidenceLine(evidence, 4000)],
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
        notes: [`${kitchen.id} → ${target.id} → ${kitchen.id} (pause + idle-flyt)`, evidenceLine(evidence, 4000)],
      };
    });

    await scenario('G9 genstart', async () => {
      if (!roomSounding(await kitchenRow())) {
        await quiet();
        await ha.service('media_player', 'media_play', {entity_id: kitchenEntity});
        if (!(await sound(4000)).ok) return {problems: ['Køkkenalrum spillede ikke før genstarten']};
      }
      shared.catalog = await pc.aliases().catch(() => null);
      await supervisor(`/addons/${speakers.slug}/restart`, 'post');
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
      const now = await pc.rooms();
      const problems = [];
      for (const row of now) if (!row.owntone_up) problems.push(`${row.id} ikke tilgængelig i /api/rooms`);
      for (const entity of [kitchenEntity, ...otherEntities])
        if ((await ha.state(entity)).state === 'unavailable') problems.push(`${entity} er unavailable i HA`);
      problems.push(...(await panel.speakerOptions(now)));
      const target = silentTargets[0];
      if (!target || !shared.catalog?.binding) return {problems, notes: ['intet rumskift (intet katalog fra før G9)']};
      const paused = await pauseKitchen();
      if (!paused.ok) return {problems: [...problems, 'Køkkenalrum kunne ikke sættes på pause']};
      // The catalog read before the restart: after R1 a room switch needs no fresh read.
      const old = await moveIdle(target.id, shared.catalog.binding);
      if (!old.ok) problems.push(`${old.problems.join('; ')} med kataloget fra før genstarten`);
      else problems.push(...old.problems);
      const back = await moveIdle(kitchen.id);
      problems.push(...back.problems);
      return {problems, notes: [`${now.length} rum`, old.ok ? 'rumskift uden ny katalog-læsning' : '']};
    });

    await scenario('G8 transfer fra appen', async () => ({
      status: 'manuel',
      detail: 'telefonens Spotify-app → »Køkkenalrum« (≤ 10 %): lyd ≤ 4 s, ingen »could not find track«; '
        + 'tilbage til telefonen stopper HomePod\'en ≤ 2 s',
    }));
    check.record('scenarie G14–G16 fysisk lyd i r6/r7', STORIES, 'afventer ejer',
      'ejeren lytter selv i Frida\'s og Svend\'s værelser, når det passer familien');
  } finally {
    // Back to a quiet kitchen with the session bound there; twice, as a start on its way may land late.
    for (const pause of [0, 4000]) {
      await sleep(pause);
      await ha.service('media_player', 'media_pause', {entity_id: kitchenEntity}).catch(() => {});
    }
    try {
      const aliases = await pc.aliases();
      if (aliases.binding?.room_id !== kitchen.id) await pc.switchIdle(kitchen.id, aliases.binding);
    } catch {}
    watching = false;
    await watcher;
  }
}

// Control's media_player entities (the account and the rooms): their attributes carry the budget state.
async function podconnectStates(ha, env) {
  const ids = new Set(env.podconnectEntities);
  return (await ha.get('/api/states')).filter(state => ids.has(state.entity_id));
}
