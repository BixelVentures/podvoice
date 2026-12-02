// The domain pages' surfaces (A-Robot, A-Tesla, Robot-Sticky*) with the canvas's own sample content: the status
// hero (Robot S with its arcs, Tesla L with the car), »Mere ▾« with its fold and its menu, the sticky line, the room
// chips, the options card, the −/+ stepper, the maintenance meters, an event row and Tesla's Adgang surfaces.
import {useState} from 'react';
import {AccessGlyph, ActionRow, Spinner} from '../ActionTile';
import {Button} from '../Button';
import {Segment} from '../Controls';
import {
  ActionDrawer, ActionMenu, DotChip, EventRow, HeroBig, HeroFooter, HeroMetrics, MeterRow, MoreKey, OptionsCard,
  ProgressCells, SettingRow, StatusHero, Stepper, StickyLine,
} from '../Domain';
import type {MenuGroup} from '../Domain';
import {HeroArcs, HeroCar} from '../DotMaterial';
import {Fresh} from '../Fresh';

const noop = () => undefined;
const GROUPS: MenuGroup[] = [
  {id: 'transport', title: 'Rengøring', actions: [{id: 'return', label: 'Kør til basen', onPress: noop},
    {id: 'stop', label: 'Afslut rengøring', tone: 'fare', onPress: noop}]},
  {id: 'base', title: 'Basen', actions: [{id: 'empty', label: 'Tøm støvbeholder', icon: 'empty', onPress: noop},
    {id: 'wash', label: 'Stop moppevask', icon: 'wash', tone: 'amber', onPress: noop},
    {id: 'dry', label: 'Tør moppe', icon: 'dry', onPress: noop}]},
];
const ROOMS = ['Køkkenalrum', "Frida's Værelse", 'Entré', 'Gang'];

const degrees = (value: number) => `${String(value)}°`;

export function DomainGallery() {
  const [open, setOpen] = useState(true);
  const [rooms, setRooms] = useState<Record<string, boolean>>({Køkkenalrum: true, Entré: true});
  const [type, setType] = useState('both');
  const [suction, setSuction] = useState('max');
  const [temp, setTemp] = useState(21);
  return (
    <div className="flex w-[744px] flex-col gap-8">
      <div className="flex flex-col gap-8" data-gallery="robot-hero">
        <StatusHero variant="robot" surface="robotActive" eyebrow="Støvsugning og gulvvask" title="Rengør"
          sub="Stueplan (2025) · 6 områder" art={<HeroArcs running className="fill-pv-robot-dot" />}
          footer={(
            <HeroFooter lead={<ProgressCells percent={38} label="38 %" />} actions={(
              <>
                <MoreKey isExpanded={open} controls="gallery-more" onPress={() => {
                  setOpen(value => !value);
                }} />
                <Button variant="primaer" size={56}>Pause</Button>
              </>
            )} />
          )} />
        <ActionDrawer id="gallery-more" groups={GROUPS} isOpen={open} />
      </div>
      <div data-gallery="robot-hero-fejl">
        <StatusHero variant="robot" surface="robot" eyebrow="Robotfejl" title="Hovedbørsten sidder fast"
          titleTone="danger" notice={{id: 'f', level: 'fejl', title: 'Sluk robotten før du fjerner hår og genstande.'}}
          corner={<Fresh text="Opdateret 9. nov., 11.02" />}
          art={<HeroArcs broken className="fill-pv-grey opacity-45" />}
          footer={<HeroFooter actions={<Button variant="primaer" size={56}>Fortsæt</Button>} />} />
      </div>
      <div className="relative h-[280px]" data-gallery="sticky-line">
        <StickyLine isShown surface="robot" dot="robot" title="Rengør" label="Robotstøvsuger, handlinger"
          sub="Støvsugning og gulvvask · 6 områder" primary={<Button variant="primaer" size={44}>Pause</Button>}
          more={<MoreKey size={44} isExpanded onPress={noop} />} />
        <div className="absolute top-20 right-0"><ActionMenu id="gallery-menu" groups={GROUPS} isOpen /></div>
      </div>
      <div className="grid grid-cols-4 gap-2.5" data-gallery="dot-chips">
        {ROOMS.map(room => (
          <DotChip key={room} label={room} isSelected={!!rooms[room]} onPress={() => {
            setRooms(current => ({...current, [room]: !current[room]}));
          }} />
        ))}
      </div>
      <div data-gallery="options-card">
        <OptionsCard>
          <SettingRow label="Type" labelId="g-type" main>
            <Segment aria-labelledby="g-type" size={56} slots={5} value={type} onChange={setType}
              options={[{id: 'both', label: 'Støvsug og vask'}, {id: 'vac', label: 'Støvsug'},
                {id: 'mop', label: 'Vask'}]} />
          </SettingRow>
          <SettingRow label="Sugeevne" labelId="g-suction">
            <Segment aria-labelledby="g-suction" slots={5} value={suction} onChange={setSuction}
              options={[{id: 'quiet', label: 'Stille'}, {id: 'balanced', label: 'Balanceret'},
                {id: 'turbo', label: 'Turbo'}, {id: 'max', label: 'Maks.'}]} />
          </SettingRow>
        </OptionsCard>
      </div>
      <div className="grid grid-cols-[1.5fr_1fr] gap-4" data-gallery="events-care">
        <div className="flex flex-col gap-3.5 rounded-pv-widget bg-pv-surface p-6 shadow-pv-edge">
          <EventRow time="9. nov. · 14.18" title="Senest afsluttet" detail="Stueplan (2025) · 0,2 m² · 1,1 min" />
          <EventRow time="8. nov. · 11.22" title="Start anmodet" detail="Stueplan (2025) · 6 områder · 2 gange"
            action={<Button variant="sekundaer" size={44} className="text-[15px]">Vælg igen</Button>} />
        </div>
        <div className="flex flex-col gap-3.5 rounded-pv-widget bg-pv-surface p-6 shadow-pv-edge">
          <MeterRow label="Hovedbørste" value="142 t" percent={47} due={false} />
          <MeterRow label="Filter" value="12 t" percent={8} due />
        </div>
      </div>
      <div data-gallery="tesla-hero">
        {/* The redesign v4: Robot's L anatomy. The title is the car's state, the charge and the range under it, the
            battery on the sub's baseline; the car a silhouette above the foot; the foot the access metrics (the amber
            dot on what is open) and two K-Btn 56, the trunk's outline key and the lock's primary last; the lock on
            its way: the spinner and its word in the key. */}
        <StatusHero variant="robot" size="L" surface="teslaLive" eyebrow="Model Y" title="Klima tændt"
          sub="Ikke tilsluttet · 320 km"
          big={<HeroBig size="L" value="64" />}
          art={<HeroCar level={0.64} tone="climate" warm clearFoot silhouette scale={0.92}
            className="bottom-[126px]" />}
          footer={(
            <HeroFooter
              lead={<HeroMetrics stacked items={[{label: 'Døre', value: 'Låst', rolling: true},
                {label: 'Bagagerum', value: 'Åbent', rolling: true, alert: true}]} />}
              actions={(
                <>
                  <Button variant="kant" size={56} disabledLook="solid" className="w-[208px]">
                    <span className="inline-flex" aria-hidden="true"><AccessGlyph kind="trunk" open size={20} /></span>
                    Luk bagagerum
                  </Button>
                  <Button variant="primaer" size={56} disabledLook="solid" className="w-[168px]">
                    <span className="inline-flex" aria-hidden="true"><Spinner size={20} /></span>
                    Låser op…
                  </Button>
                </>
              )} />
          )} />
      </div>
      <div data-gallery="tesla-hero-lavt">
        {/* The battery under 10 % (the owner's photo, 2 Dec): asleep, the age in hours, the red notice in the sub's
            place, the red figure and the car's two red columns. */}
        <StatusHero variant="robot" size="L" surface="tesla" eyebrow="Model Y" title="Sover"
          corner={<Fresh text="Opdateret for 2 timer siden" />}
          notice={{id: 'battery', level: 'fejl', title: 'Meget lavt batteri · 26 km · ikke tilsluttet'}}
          big={<HeroBig size="L" value="7" tone="danger" />}
          art={<HeroCar level={0.07} tone="critical" clearFoot silhouette scale={0.92}
            className="bottom-[126px]" />}
          footer={(
            <HeroFooter
              lead={<HeroMetrics stacked items={[{label: 'Døre', value: 'Låst', rolling: true},
                {label: 'Bagagerum', value: 'Lukket', rolling: true}]} />}
              actions={(
                <>
                  <Button variant="kant" size={56} disabledLook="solid" className="w-[208px]">
                    <span className="inline-flex" aria-hidden="true">
                      <AccessGlyph kind="trunk" open={false} size={20} />
                    </span>
                    Åbn bagagerum
                  </Button>
                  <Button variant="primaer" size={56} disabledLook="solid" className="w-[168px]">
                    <span className="inline-flex" aria-hidden="true"><AccessGlyph kind="lock" open={false} size={20} /></span>
                    Lås op
                  </Button>
                </>
              )} />
          )} />
      </div>
      {/* A-Tesla »Adgang«: the stacked surfaces at the card's width (312), in every state. */}
      <div className="grid grid-cols-[repeat(2,312px)] gap-3" data-gallery="access-tiles">
        <ActionRow label="Døre" value="Låst" action="Lås op" tone="calm"
          glyph={<AccessGlyph kind="lock" open={false} />} />
        <ActionRow label="Døre" value="Ulåst" action="Lås" tone="attention" glyph={<AccessGlyph kind="lock" open />} />
        <ActionRow label="Døre" value="Låser…" detail="Venter på bilen" tone="busy"
          glyph={<AccessGlyph kind="lock" open={false} />} />
        <ActionRow label="Døre" value="Låst" detail="Bekræftet af bilen" tone="done"
          glyph={<AccessGlyph kind="lock" open={false} />} />
        <ActionRow label="Døre" value="Ulåst" detail="Bilen låste ikke" action="Lås" tone="error"
          glyph={<AccessGlyph kind="lock" open />} />
        <ActionRow label="Døre" value="Låst" detail="Opdateret i går 18.40" tone="calm" isDisabled
          glyph={<AccessGlyph kind="lock" open={false} />} />
        <ActionRow label="Bagagerum" value="Lukket" action="Åbn" tone="calm"
          glyph={<AccessGlyph kind="trunk" open={false} />} />
        <ActionRow label="Bagagerum" value="Åbent" action="Luk" tone="attention"
          glyph={<AccessGlyph kind="trunk" open />} />
        <ActionRow label="Bagagerum" value="Lukket" detail="Bagagerummet åbnede ikke" action="Åbn" tone="error"
          glyph={<AccessGlyph kind="trunk" open={false} />} />
      </div>
      <div className="flex items-center gap-6" data-gallery="stepper">
        <Stepper value={temp} format={degrees} decrementLabel="Sænk temperatur" incrementLabel="Hæv temperatur"
          onDecrement={() => {
            setTemp(value => value - 1);
          }} onIncrement={() => {
            setTemp(value => value + 1);
          }} />
        <Stepper value={21} format={degrees} muted canDecrement={false} canIncrement={false} decrementLabel="Sænk temperatur"
          incrementLabel="Hæv temperatur" onDecrement={noop} onIncrement={noop} />
      </div>
    </div>
  );
}
