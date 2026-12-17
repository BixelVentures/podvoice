// The design canvas's own sample content for every K-Widget state (K-Widget's table; HA Green 9 Nov 14.30 and the
// product's texts), so the kit gallery can be laid next to the canvas's W-* boards. Test and gallery data only.
import type {WidgetHour, WidgetKind, WidgetProps} from '../Widget';

type Sample = Omit<WidgetProps, 'kind' | 'state'>;

const hours: WidgetHour[] = [['15.00', '8°'], ['16.00', '8°'], ['17.00', '7°'], ['18.00', '7°'], ['19.00', '7°']]
  .map(([time = '', value = '']) => ({time, value, glyph: 'cloud'}));
const weather: Sample = {big: '8°', prim: 'Skyet', ctx: 'Højst 8° · lavest 6°', hours};

export const WIDGET_SAMPLES: Record<WidgetKind, Record<string, Sample>> = {
  vejr: {
    // Data over 30 minutes old carries K-Fresh as a badge in the head (G7 #8).
    sidstkendt: {...weather, fresh: 'Opdateret 13.58'},
    frisk: weather,
    ukendt: {big: '—', prim: 'Vejret kunne ikke hentes', ctx: 'Home Assistant svarer ikke lige nu'},
  },
  robot: {
    oplader: {prim: 'Oplader', ctx: 'Batteri 100 % · senest 0,2 m² · 1,1 min'},
    rengoer: {prim: 'Rengør', ctx: 'Støvsugning og gulvvask', action: {label: 'Pause', onPress: () => undefined}},
    pause: {prim: 'På pause', ctx: 'Robotten mangler vand', alert: 'warning',
      action: {label: 'Fortsæt', onPress: () => undefined}},
    tilbasen: {prim: 'Kør til basen', ctx: 'Robotten sendes til basen.'},
    fejl: {prim: 'Robotfejl', ctx: 'Hovedbørsten sidder fast', alert: 'error'},
    ukendt: {prim: 'Status ukendt', ctx: 'Senest ved basen'},
  },
  lys: {
    ikkeforbundet: {prim: 'Ikke forbundet', ctx: 'Køkkenalrum'},
    taendt: {prim: 'Tændt', ctx: 'Køkkenalrum · 80 %'},
    slukket: {prim: 'Slukket', ctx: 'Køkkenalrum'},
    ukendt: {prim: 'Status ukendt', ctx: 'Køkkenalrum'},
  },
  tesla: {
    // The canvas's »Ulåst · bagagerum åbent« is cut at S (on the canvas too); the product says »Ulåst« alone.
    sidstkendt: {prim: '81 %', ctx: 'Ulåst', alert: 'warning', level: 0.81},
    // »Lader · forventet færdig 20.43« is cut at S too; the product's own line is »Lader«.
    lader: {prim: '81 %', ctx: 'Lader', level: 0.81},
    klima: {prim: '81 %', ctx: 'Klima · varmer', level: 0.81},
    laast: {prim: '81 %', ctx: 'Låst · 313 km', level: 0.81},
    ikkeforbundet: {prim: 'Ikke forbundet', ctx: 'Kræver tilslutning', level: 0},
  },
  pligter: {
    aktiv: {prim: '5 tilbage', ctx: '3 af 8 klaret'},
    klar: {prim: 'Alt er klaret', ctx: '8 af 8 klaret'},
    tom: {prim: 'Ingen pligter', ctx: 'I dag'},
    ikketilg: {prim: 'Tjek tavlen', ctx: 'Åbn pligter'},
  },
  musik: {
    playlister: {size: 'L', prim: 'Playlister', ctx: 'Fra jeres bibliotek',
      musicRows: ['Fredagsbar', 'Søndagsmorgen i køkkenet', 'Julehygge']
        .map(name => ({name, uri: name, artwork: null}))},
    seneste: {size: 'L', prim: 'Hør igen', ctx: 'Senest spillet',
      musicRows: [{name: 'Kind of Blue', uri: 'album', artwork: null}]},
    soeg: {size: 'L', prim: 'Find musik', ctx: 'Søg efter sange og kunstnere', musicRows: []},
    tom: {prim: 'Hjem fra skole', ctx: 'Til eftermiddagen', tile: 'music'},
    ikketilg: {prim: 'Vælg musik', ctx: 'Dine playlister', tile: 'disc'},
    forslag: {size: 'L', prim: 'AI-forslag', ctx: 'Til torsdag morgen',
      musicRows: ['Rolig morgen', 'Morgenjazz', 'Kaffe og klaver']
        .map(name => ({name, uri: name, artwork: null}))},
  },
  radio: {
    // Radio's context line may take two lines (`ctxLines`): every station mark stands, spaced without dots; the
    // wall's own room is never named (»Spiller«).
    vaelg: {prim: 'Vælg station', ctx: 'P1\u2002P3\u2002P4\u2002P6\u2002P8', tile: 'radio', ctxLines: 2},
    spiller: {prim: 'P8 Jazz', ctx: 'Spiller', logo: 'assets/radio-p8-jazz.svg', ctxLines: 2},
    starter: {prim: 'P8 Jazz', ctx: 'Starter P8 Jazz…', logo: 'assets/radio-p8-jazz.svg', ctxLines: 2},
    ikketilg: {prim: 'Ikke tilgængelig', ctx: 'Home Assistant svarer ikke', tile: 'radio', ctxLines: 2},
  },
  opskrift: {
    igang: {label: 'Opskrift', prim: 'Burgerboller', ctx: 'Trin 2 af 5', tile: 'recipe', steps: {total: 5, current: 2}},
    katalog: {prim: '9 opskrifter', ctx: '5 kategorier', tile: 'recipe'},
    tom: {prim: 'Ingen opskrifter', ctx: 'Der er ingen opskrifter endnu.', tile: 'recipe'},
  },
  timer: {
    start: {prim: 'Start en timer', ctx: 'Senest brugt 5:00'},
    startTom: {prim: 'Start en timer', ctx: ' '},
    koerer: {prim: '3:42', ctx: 'Tæller ned', ring: 0.74},
    pause: {prim: '3:42', ctx: 'På pause', ring: 0.74},
    faerdig: {prim: 'Tiden er gået', ctx: 'Stop alarm', ring: 1},
  },
  svar: {
    seneste: {prim: 'Atlético 1–2 Barcelona', ctx: 'Resultat · 11.32'},
    tom: {prim: 'Intet at vise endnu', ctx: 'Ingen svar endnu'},
  },
};
