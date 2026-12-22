// Whose Spotify: the round mark in Find musik's search field, and its sheet »Hvis Spotify?«. All of it reads one hook
// (lib/ha/profile.ts useProfile). A press sends once, answers at once on its row, and never touches the music: the
// choice counts from the next music that is chosen. A profile that is not connected can be pressed too; it says what
// is missing and sends nothing.
import {useEffect, useState} from 'react';
import {create, useStore} from 'zustand';
import {commands, failed} from '../../lib/ha/commands';
import type {Wish} from '../../lib/ha/commands';
import {enginePlaying} from '../../lib/ha/media';
import type {Profile, ProfileView} from '../../lib/ha/profile';
import {chooseProfile, genitive, PROFILE_KEY, useProfile} from '../../lib/ha/profile';
import {useCatalog, useEntities, useLink} from '../../lib/ha/transport';
import {NoticeSlot, ProfileMark, Sheet, SheetBody, SheetRow, TapButton} from '../../ui';
import type {ShownNotice} from '../../ui';

// `told`: the failed press the sheet has already told, so Find musik does not say it again.
const useSheet = create<{open: boolean; told: number}>(() => ({open: false, told: 0}));
const close = () => { useSheet.setState({open: false}); };
// The chosen row says »Valgt« this long before the sheet goes by itself.
const DONE_MS = 700;

/** The mark in the search field: whose lists, search and next start it is. */
export function ProfileKey({now}: {now: ProfileView}) {
  const open = useSheet(state => state.open);
  useEffect(() => close, []);
  const {name, home, picture, order} = now.chosen;
  return (
    <>
      <TapButton className="-mr-1 grid size-11 shrink-0 place-items-center rounded-full
        data-[pressed]:scale-[.95] data-[pressed]:brightness-[.92]"
        aria-label={`${home ? 'Husets' : genitive(name)} Spotify · Skift profil`} aria-haspopup="dialog"
        data-profile={now.chosen.id} onPress={() => { useSheet.setState({open: true}); }}>
        <ProfileMark name={name} home={home} picture={picture} order={order} size={36} />
      </TapButton>
      <Sheet id="profile-picker" isOpen={open} onClose={close} title="Hvis Spotify?"
        description="Gælder, næste gang I vælger musik.">
        <ProfileRows now={now} />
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
  needs_login: {detail: 'Skal kobles til igen',
    title: name => `${name} skal kobles til igen`, text: () => 'Det gøres i Home Assistant under PodConnect.'},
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
  if (!asked || (now.chosen.id === asked.id && now.phase !== 'switching')) return null;
  const id = `profile-${String(wish.seq)}`;
  // PodConnect says who is chosen, so it is only unknown while PodConnect cannot be heard or is still at it.
  if (wish.phase === 'unknown' && (!connected || now.phase === 'switching')) {
    return {id, level: 'info', title: 'Vi kan ikke se det lige nu', text: 'Se her igen om lidt, før I prøver igen.'};
  }
  const why = Object.hasOwn(MISSING, wish.reason) ? missing({...asked, state: wish.reason as Profile['state']}, id)
    : null;
  if (why) return why;
  const still = now.chosen.id === asked.id ? '' : `${now.chosen.name} er stadig valgt. `;
  return {id, level: 'fejl', title: `Kunne ikke skifte til ${asked.name}`,
    text: wish.phase === 'not_sent' ? `${still}Der er ingen forbindelse.` : `${still}Prøv igen om lidt.`};
}

function ProfileRows({now}: {now: ProfileView}) {
  const place = usePlace();
  const outcome = useStore(commands.store, state => state.outcomes[PROFILE_KEY]);
  // The press made in this sheet, and what it came to say. It stands until the next press, or the sheet is closed.
  const [pressed, setPressed] = useState(0);
  const [told, setTold] = useState<{wish: Wish} | {missing: Profile} | null>(null);
  const {connected} = useLink();
  const {wish, switching, chosen, playing} = now;
  if (failed(wish) && wish.seq === pressed && !told) setTold({wish});
  const notice = !told ? null : 'wish' in told ? failure(told.wish, now, connected)
    : missing(told.missing, `missing-${told.missing.id}`);
  const toldSeq = told && 'wish' in told ? told.wish.seq : 0;
  useEffect(() => { if (toldSeq) useSheet.setState({told: toldSeq}); }, [toldSeq]);
  const done = pressed > 0 && outcome?.seq === pressed && outcome.as === 'confirmed';
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(close, DONE_MS);
    return () => { clearTimeout(timer); };
  }, [done]);
  const press = (row: Profile) => {
    setTold(null);
    if (MISSING[row.state]) setTold({missing: row});
    else if (row.id === chosen.id) {
      if (!switching) close();
    } else setPressed(chooseProfile(row.id, now.entityId));
  };
  return (
    <SheetBody foot={<NoticeSlot notice={notice} className="mt-pv-s2" />}>
      <div className="grid gap-pv-s2" role="group" aria-label="Spotify-profiler">
        {now.profiles.map(row => {
          const mine = row.id === chosen.id;
          const busy = mine && (!!switching || now.phase === 'switching');
          const detail = MISSING[row.state]?.detail ?? (playing?.id === row.id && place ? place
            : row.home ? 'Husets egen profil' : '');
          return (
            <SheetRow key={row.id} data-profile-row={row.id} name={row.name} detail={detail} chosen={mine}
              pending={busy}
              mark={<ProfileMark name={row.name} home={row.home} picture={row.picture} order={row.order} size={48} />}
              {...(busy ? {status: 'Skifter…'} : mine ? {status: 'Valgt'} : {})}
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
  const wish = open ? undefined : now?.wish;
  return <NoticeSlot compact notice={now && wish && wish.seq !== told ? failure(wish, now, connected) : null} />;
}
