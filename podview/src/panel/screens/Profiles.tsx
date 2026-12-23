// Whose Spotify: the round mark in Find musik's search field, and its sheet »Hvis Spotify?«. All of it reads one hook
// (lib/ha/profile.ts useProfile). A press sends once, answers at once on its row, and never touches the music: the
// choice counts from the next music that is chosen. An account that is not connected can be pressed too; it says what
// is missing and sends nothing. One account is Standard, the others are guests; the iPad on the wall can make a guest
// the Standard, a computer that has the page open cannot.
import {useEffect, useState} from 'react';
import {create, useStore} from 'zustand';
import {commands, failed, inFlight} from '../../lib/ha/commands';
import type {Wish} from '../../lib/ha/commands';
import {enginePlaying} from '../../lib/ha/media';
import {loginText} from '../../lib/ha/errors';
import {genitive} from '../../lib/ha/outcome';
import type {Profile, ProfileView} from '../../lib/ha/profile';
import {chooseProfile, chooseStandard, PROFILE_KEY, spotifyOf, STANDARD_KEY, useProfile}
  from '../../lib/ha/profile';
import {transport, useCatalog, useEntities, useLink} from '../../lib/ha/transport';
import {Button, NoticeSlot, ProfileMark, Sheet, SheetBody, SheetRow, TapButton} from '../../ui';
import type {ShownNotice} from '../../ui';
import {isIpadCompanion} from '../health';

// `told`: the failed press the sheet has already told, so Find musik does not say it again.
// `standard`: the sheet asks who the Standard is, not whose Spotify comes next.
const useSheet = create<{open: boolean; standard: boolean; told: number}>(
  () => ({open: false, standard: false, told: 0}));
const close = () => { useSheet.setState({open: false}); };
const show = (standard: boolean) => { useSheet.setState({open: true, standard}); };
// The chosen row says »Valgt« this long before the sheet goes by itself.
const DONE_MS = 700;

const NEXT = 'Gælder, næste gang I vælger musik.';
// PodConnect's own rule (profiles.py): a guest is a guest until the music has been still for this long.
const BACK = 'Efter 30 min uden musik er det skærmens Standard igen.';
const STANDARD = 'Den Spotify, skærmen selv går tilbage til.';

/** The mark in the search field: whose lists, search and next start it is. */
export function ProfileKey({now}: {now: ProfileView}) {
  const {open, standard} = useSheet();
  useEffect(() => close, []);
  const {name, picture, order} = now.chosen;
  return (
    <>
      <TapButton className="-mr-1 grid size-11 shrink-0 place-items-center rounded-full
        data-[pressed]:scale-[.95] data-[pressed]:brightness-[.92]"
        aria-label={`${spotifyOf(now.chosen)} · Skift profil`} aria-haspopup="dialog"
        data-profile={now.chosen.id} onPress={() => { show(false); }}>
        <ProfileMark name={name} picture={picture} order={order} size={36} />
      </TapButton>
      <Sheet id="profile-picker" isOpen={open} onClose={close}
        title={standard ? 'Hvem er Standard?' : 'Hvis Spotify?'}
        {...(standard ? {back: <Button variant="sekundaer" size={44} icon="back" autoFocus
          onPress={() => { show(false); }}>Tilbage</Button>} : {})}
        description={standard ? STANDARD : now.chosen.home || MISSING[now.standard.state] ? NEXT : `${NEXT} ${BACK}`}>
        <ProfileRows now={now} standard={standard} />
      </Sheet>
    </>
  );
}

// Where Spotify plays now, in words. Paused music is not »spiller«.
function usePlace(): string {
  const {rooms} = useCatalog();
  const players = useEntities(rooms.flatMap(room => room.players));
  const names = rooms.filter(room => players.some(entity => !!entity && room.players.includes(entity.entity_id) &&
    entity.attributes.podconnect_source === 'spotify' && enginePlaying(entity.state))).map(room => room.name);
  return names.length > 2 ? `Spiller i ${String(names.length)} rum` : names.length ? `Spiller i ${names.join(' og ')}`
    : '';
}

const MISSING: Partial<Record<Profile['state'], {detail: string; title: (name: string) => string;
  text: (name: string) => string}>> = {
  needs_phone: {detail: 'Mangler at blive forbundet',
    title: name => `${name} er ikke forbundet endnu`,
    text: name => `Vælg højttaleren i Spotify på ${genitive(name)} telefon én gang.`},
  needs_login: {detail: 'Skal logges ind igen',
    title: loginText, text: () => 'Det gøres i Home Assistant under PodConnect.'},
  needs_update: {detail: 'Højttaleren skal opdateres',
    title: name => `${name} kan ikke vælges endnu`, text: () => 'Højttaleren skal opdateres først.'},
};

const missing = ({name, state}: Profile, id: string): ShownNotice | null => {
  const why = MISSING[state];
  return why ? {id, level: 'info', title: why.title(name), text: why.text(name)} : null;
};

/** What a choice that did not succeed says, as things stand now, or null: a newer choice took its place, it happened
 * after all, or it is not a failure. */
function failure(wish: Wish, now: ProfileView, connected: boolean): ShownNotice | null {
  if (!failed(wish) || wish.reason === 'superseded') return null;
  const asked = now.profiles.find(row => row.id === wish.value);
  const standard = wish.key === STANDARD_KEY;
  const stands = standard ? now.standard : now.chosen;
  if (!asked || (stands.id === asked.id && (standard || now.phase !== 'switching'))) return null;
  const id = `profile-${String(wish.seq)}`;
  // PodConnect says who is chosen, so it is only unknown while PodConnect cannot be heard or is still at it.
  if (wish.phase === 'unknown' && (!connected || now.phase === 'switching')) {
    return {id, level: 'info', title: 'Vi kan ikke se det lige nu', text: 'Se her igen om lidt, før I prøver igen.'};
  }
  const why = Object.hasOwn(MISSING, wish.reason) ? missing({...asked, state: wish.reason as Profile['state']}, id)
    : null;
  if (why) return why;
  const still = stands.id === asked.id ? '' : `${stands.name} er stadig ${standard ? 'standard' : 'valgt'}. `;
  return {id, level: 'fejl',
    title: standard ? `Kunne ikke gøre ${asked.name} til standard` : `Kunne ikke skifte til ${asked.name}`,
    text: wish.phase === 'not_sent' ? `${still}Der er ingen forbindelse.` : `${still}Prøv igen om lidt.`};
}

// Standard cannot be used: PodConnect uses another account until it can again.
function standardAway({standard, chosen}: ProfileView): ShownNotice | null {
  const why = chosen.id === standard.id ? null : missing(standard, 'standard-away');
  return why ? {...why, text: `${why.text ?? ''} ${spotifyOf(chosen)} bruges imens.`} : null;
}

// Only the wall itself chooses the Standard, and only where PodConnect can.
const canChooseStandard = () =>
  isIpadCompanion(navigator) && !!transport.current()?.services?.podconnect?.choose_standard;

function ProfileRows({now, standard}: {now: ProfileView; standard: boolean}) {
  const place = usePlace();
  const outcome = useStore(commands.store, state => state.outcomes[standard ? STANDARD_KEY : PROFILE_KEY]);
  // The press made in this sheet, and what it came to say. It stands until the next press, or the sheet is closed.
  const [pressed, setPressed] = useState(0);
  const [told, setTold] = useState<{wish: Wish} | {missing: Profile} | null>(null);
  const [view, setView] = useState(standard);
  if (view !== standard) {
    setView(standard);
    setTold(null);
  }
  const {connected} = useLink();
  const {wish, standardWish, switching, chosen, playing} = now;
  const lost = [wish, standardWish].find(row => failed(row) && row.seq === pressed);
  if (lost && !told) setTold({wish: lost});
  // A new Standard comes first in the list the next time: no row moves away from under a finger.
  const [places] = useState(() => now.profiles.map(row => row.id));
  const rank = (row: Profile) => (places.indexOf(row.id) + 1) || places.length + 1;
  const rows = [...now.profiles].sort((a, b) => rank(a) - rank(b));
  const notice = !told ? standardAway(now) : 'wish' in told ? failure(told.wish, now, connected)
    : missing(told.missing, `missing-${told.missing.id}`);
  const toldSeq = told && 'wish' in told ? told.wish.seq : 0;
  useEffect(() => { if (toldSeq) useSheet.setState({told: toldSeq}); }, [toldSeq]);
  const done = pressed > 0 && outcome?.seq === pressed && outcome.as === 'confirmed';
  useEffect(() => {
    if (!done) return;
    // A new Standard: back to whose Spotify it is, where it stands.
    const timer = setTimeout(standard ? () => { show(false); } : close, DONE_MS);
    return () => { clearTimeout(timer); };
  }, [done, standard]);
  const promoting = inFlight(standardWish) ? standardWish.value : null;
  // The row that is filled: the next music's account, or the Standard (the one on its way there).
  const mine = (row: Profile) => standard ? row.id === (promoting ?? now.standard.id) : row.id === chosen.id;
  const press = (row: Profile) => {
    setTold(null);
    if (MISSING[row.state] && !(standard && row.home)) setTold({missing: row});
    else if (!mine(row)) setPressed((standard ? chooseStandard : chooseProfile)(row.id, now.entityId));
    else if (standard ? !promoting : !switching) {
      if (standard) show(false);
      else close();
    }
  };
  const turn = !standard && canChooseStandard();
  return (
    <SheetBody foot={(
      <>
        <NoticeSlot notice={notice} className="mt-pv-s2" />
        {turn ? (
          <div className="mt-pv-s2 -mb-pv-s2 flex justify-center">
            <Button variant="quiet" size={44} onPress={() => {
              setPressed(0);
              show(true);
            }}>Skift Standard</Button>
          </div>
        ) : null}
      </>
    )}>
      <div className="grid gap-pv-s2" role="group" aria-label="Spotify-profiler">
        {rows.map(row => {
          const busy = mine(row) && (standard ? !!promoting : !!switching || now.phase === 'switching');
          const detail = [row.home ? 'Standard' : 'Gæst',
            MISSING[row.state]?.detail ?? (playing?.id === row.id ? place : '')].filter(Boolean).join(' · ');
          return (
            <SheetRow key={row.id} data-profile-row={row.id} name={row.name} detail={detail} chosen={mine(row)}
              pending={busy}
              mark={<ProfileMark name={row.name} picture={row.picture} order={row.order} size={48} />}
              {...(busy ? {status: standard ? 'Gemmer…' : 'Skifter…'} : mine(row) ? {status: 'Valgt'} : {})}
              onPress={() => { press(row); }} />
          );
        })}
      </div>
    </SheetBody>
  );
}

/** A choice that failed after its sheet was closed: said once in Find musik, until somebody has been there. */
export function ProfileNotice() {
  const now = useProfile();
  const {open, told} = useSheet();
  const {connected} = useLink();
  const notice = !now || open ? null : [now.wish, now.standardWish]
    .map(wish => wish && wish.seq > told ? failure(wish, now, connected) : null).find(Boolean);
  return <NoticeSlot compact notice={notice ?? null} />;
}
