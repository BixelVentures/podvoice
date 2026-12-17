// The top bar reads the same speaker, start, radio and command wishes as Musik. Only the separate transport key
// acts on a speaker. The title stays navigable even if the state is stale or belongs to someone else.
import {useStore} from 'zustand';
import {commands} from '../../lib/ha/commands';
import type {Wish} from '../../lib/ha/commands';
import {enginePlaying, isMuted, media, mutedLevels, playKey, wishedPlay} from '../../lib/ha/media';
import {accountOf, isActive, MOVE_KEY, ownMusic, sourceOf, useSpeakers} from '../../lib/ha/podconnect';
import {radio, RADIO_KEY} from '../../lib/ha/radio';
import {useEntity, useLink} from '../../lib/ha/transport';
import {Button, cx, Glyph, pressable, TapButton} from '../../ui';
import {MusicArtwork} from '../../ui/Cover';
import {useNav} from '../nav';
import {useRoomName, useRoomPlayer, useShownPlayer} from './Music';
import {useRadioNow} from './radio-now';

const waiting = (wish: Wish | undefined) => wish?.phase === 'sending' || wish?.phase === 'awaiting';

export function MiniPlayer() {
  const {current} = useRoomPlayer();
  const {connected} = useLink();
  const pending = useSpeakers(state => state.pending);
  const failed = useSpeakers(state => state.failed);
  const queued = useSpeakers(state => state.queued);
  const selected = useSpeakers(state => state.following ?? state.nextDestination);
  const target = pending?.to ?? current ?? selected;
  const room = useRoomName(target);
  const entity = useEntity(target);
  const {model, lastKnown} = useShownPlayer(entity, target ?? '');
  const remembered = useStore(mutedLevels, state => target ? state.levels[target] : undefined);
  const play = useStore(commands.store, state => target ? state.wishes[playKey(target)] : undefined);
  const move = useStore(commands.store, state => state.wishes[MOVE_KEY]);
  const radioWish = useStore(commands.store, state => state.wishes[RADIO_KEY]);
  const moving = move?.entityId === target && waiting(move);
  const playing = enginePlaying(wishedPlay(play) ?? model?.state);
  const other = accountOf(entity) === 'other' && isActive(entity);
  const offline = !current || !connected || lastKnown || !model?.available || model.state === 'unavailable';

  // Only offer Stop when both the station's owner and this speaker confirm the broadcast in this room.
  const live = useRadioNow();
  const starting = live.phase === 'starter' && live.destination?.entity_id === target;
  const onRadio = sourceOf(entity) === 'radio';
  const here = live.current?.entity_id === target;
  const broadcast = onRadio && here && live.phase === 'spiller' && entity?.state === 'playing';
  const canStop = broadcast && live.current?.available && live.live?.actions.includes('stop');
  const radioHere = !pending && (onRadio || starting || (here && (live.phase === 'spiller' || live.stopping)));
  const radioBusy = radioHere && (live.stopping || waiting(radioWish));
  const station = radioHere && (broadcast || starting) ? live.station : null;
  const title = pending?.title ?? (radioHere ? station?.name ?? 'Radio' : model?.title);
  const picture = pending ? pending.artwork : radioHere ? station?.logo : model?.artwork;

  const error = failed?.to === target ? failed.outcome : move?.entityId === target ? move.phase
    : radioHere && radioWish?.entityId === target ? radioWish.phase : play?.phase;
  const notice = error === 'unknown' ? 'Ikke bekræftet' : error === 'not_sent' ? 'Ikke sendt'
    : error === 'rejected' ? 'Afvist' : '';
  const volume = model?.volume;
  const sound = isMuted(model, remembered) || volume === 0 ? 'Lydløs' : volume == null ? 'Ukendt lydstyrke'
    : volume <= 0.1 ? String(Math.round(volume * 100)) + ' %' : '';
  let status = '';
  // Without a destination the chip is just the shortcut to Find musik.
  if (!target) status = '';
  else if (offline) status = 'Offline';
  else if (other) status = 'Anden konto';
  else if (pending) status = 'Starter…';
  else if (moving) status = 'Flytter…';
  else if (queued) status = 'Skifter rum…';
  else if (starting) status = 'Starter radio…';
  else if (radioBusy) status = live.stopping ? 'Stopper…' : 'Skifter…';
  else if (notice) status = notice;
  else if (radioHere && !broadcast) status = 'Radio uafklaret';
  else if (waiting(play)) status = 'Venter…';
  else if (model.state === 'buffering') status = 'Henter…';
  else if (isActive(entity)) status = sound;
  else if (model.state === 'off') status = 'Slukket';

  const line = [status, room].filter(Boolean).join(' · ');
  const allowed = target && target === current && !offline && !other && !pending && !moving && !queued &&
    !radioBusy && (!notice || playing) &&
    (radioHere ? canStop : ownMusic(entity) && (playing ? model.can.pause : model.can.play));
  const label = title ? 'Åbn afspiller · ' + title : 'Vælg musik';
  const route = radioHere ? 'radio' : title ? 'music' : 'find';
  return (
    <div id="mini-player" className="flex h-12 w-full items-center gap-1 rounded-pv-pill bg-pv-surface
      pr-0.5 pl-1.5 shadow-pv-key">
      <TapButton aria-label={status ? label + ' · ' + line : label} data-opens={route}
        className={cx(pressable, 'flex h-full min-w-0 flex-1 items-center gap-2 rounded-pv-pill text-left')}
        onPress={() => { useNav.getState().push(route); }}>
        <span className="relative grid size-9 shrink-0 place-items-center overflow-hidden rounded-full bg-pv-music">
          {title && !radioHere ? <MusicArtwork title={title} src={picture} />
            : picture ? <img className="size-full object-cover" src={picture} alt="" />
              : <Glyph name="music" size={22} />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-base leading-[18px] font-bold">{title || 'Vælg musik'}</span>
          {line ? <span className="truncate text-[14px] leading-4 font-medium text-pv-ink-3">{line}</span> : null}
        </span>
      </TapButton>
      {title && allowed ? (
        <Button size={44} variant="primaer" className="border-4 border-transparent bg-clip-padding"
          icon={broadcast ? 'stop' : playing ? 'pause' : 'play'} busy={waiting(play)}
          aria-label={broadcast ? 'Stop radio' : playing ? 'Pause' : 'Afspil'}
          onPress={() => {
            if (broadcast) radio.stop(live.current);
            else if (current) media.playPause(current, !playing);
          }} />
      ) : null}
    </div>
  );
}
