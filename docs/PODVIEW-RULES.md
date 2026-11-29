# PodView: regler for tid, inaktivitet og nat

Alle regler for tid, inaktivitet, nat, lysstyrke og fotoalbum på vægskærmen, sammenlignet med den gamle UI
(`/private/tmp/pv-old`, commit 46842a91: `podview/ui/screen-lifecycle.js`, `answer-auto-return.js`,
`widget-view.js`). Tiderne gælder Europe/Copenhagen (HA's tidszone på Green).

Status: **Som før** = samme regel. **Rettet** = rettet i 2.1.67. **Ny** = fandtes ikke før.
**Ikke porteret** = gammel regel, der bevidst ikke er med, med begrundelse. **Hul** = mangler stadig, hører til et
andet spor.

## Ro og Hjem

| Regel | Gammel UI | PodView nu | Status |
|---|---|---|---|
| Ro efter inaktivitet | 3 min uden berøring | 3 min (`IDLE_MS`, Rest.tsx) | Som før |
| Hvad nulstiller ventetiden | pointer, touch, hjul, tast, scroll | pointerdown, touchstart, tast, hjul, scroll, synlighed | Som før |
| Ro venter mens … | alarm ringer, Svar læses, tekstfelt i fokus, siden skjult, finger nede, stemme aktiv, kommando undervejs, åben dialog | alarm ringer, Svar er åben, tekstfelt i fokus, siden skjult | Som før (se næste rækker) |
| Ro på en åben opskrift | (ingen opskrifter) | Ro venter 30 min i stedet for 3 (`RECIPE_IDLE_MS`) | Ny |
| Stemme aktiv holder Ro | ja | nej | Ikke porteret: Voice PE er ikke i brug; Svar åbner med svaret og holder Ro |
| Kommando undervejs holder Ro | ja | nej | Ikke porteret: en kommando låser aldrig skærmen (AGENTS.md); et ukendt udfald vises på skærmen bagefter |
| Åben dialog holder Ro | ja | nej; Ro lukker Skærm og enhed, når den kommer | Ikke porteret: et glemt ark må ikke holde skærmen tændt hele natten |
| Ro-knappen (måne) | Ro med det samme | Ro med det samme | Som før |
| Ud af Ro | et tryk: Hjem | stryg op (som at låse en iPad op): Ro følger fingeren, Hjem skalerer ind fra 0,96 under den; slip over ¼ af højden eller kast op (> 0,5 pt/ms), ellers fjedrer Ro tilbage | Rettet (ejeren, 28. nov.; efter 2.1.67): et tryk lukkede Ro ved et uheld |
| Tryk på Ro | Hjem | kun »Stryg op for at åbne« og stregen træder frem i 3 s; kortene åbner deres egen side | Rettet (ejeren, 28. nov.) |
| Strøg nederst | – | et stryg, der begynder i de nederste 40 pt, er iPad'ens egen hjem-bevægelse og åbner aldrig | Ny |
| Stryg til siden | – | næste/forrige billede, følger fingeren; den slørede baggrund overtoner; 20 s starter forfra | Ny |
| Skærmlæser og tastatur | – | en skjult »Åbn«-knap åbner Hjem | Ny |
| Ro kommer | overtoning | blød overtoning ned over Hjem (ingen hård overgang) | Som før |
| Musik holder Ro tilbage | nej (Ro viser musikkortet) | nej (Ro viser musikkortet) | Som før |
| Tilbage til Hjem fra en side | 60 s | 120 s, indstilling `idle_home_seconds` (0–3600, 0 = fra) | Som før (ejerens indstilling, standard 120 s) |
| Sider der bliver stående | musik, opskrifter, Svar | Svar, Opskrift, Find musik | Rettet: før gik alle sider hjem efter 120 s, også en opskrift midt i madlavningen |
| Svar går selv tilbage | 30 s efter et færdigt svar (afbrudt af berøring) | ingen | Hul: hører til Svar-sporet |
| Uret flytter sig (indbrænding) | 4 px pr. minut, 5 trin | 4 px pr. minut, 5 trin, 2 s glidning | Som før |

## Nat

| Regel | Gammel UI | PodView nu | Status |
|---|---|---|---|
| Nattetid | 21–07 | 21–07 (Ro og dæmpning bruger samme tider) | Som før |
| Natskærm | sort, uret og vejret i dæmpet rødt, kun en kørende timer | sort, uret og vejret i dæmpet rødt, kun en kørende timer | Som før |
| Natskærm kun med Automatisk dæmpning | (ingen indstilling) | ja; slået fra beholder Ro dagens udseende | Ny |
| Tryk om natten | viser Foto-Ro i 30 s; første tryk åbner intet | viser Foto-Ro i 30 s uden berøring (`NIGHT_WAKE_MS`); første tryk åbner intet; i Foto-Ro gælder dagens regler (tryk = hint, stryg op = Hjem) | Rettet: var 3 min |
| Stryg op om natten | – | åbner Hjem, som om dagen (et stryg er et ønske, et tryk kan være et uheld) | Ny |

## Lysstyrke og dæmpning

Det, HA Companion-appen på iPad'en faktisk lader os styre, kræver appens kiosktilstand: sensoren
`sensor.<enhed>_kiosk_brightness` (%) og kommandoen `kiosk_set_brightness` (`level` 0–100) via
`notify.mobile_app_<enhed>` (Companion-dokumentationen, »iOS kiosk mode«). Uden kiosktilstand kan intet styres.

| Regel | Gammel UI | PodView nu | Status |
|---|---|---|---|
| Lysstyrke-skyder | kun en prøvevisning; »Indstilles på den fysiske skærm« | skærmens rigtige lysstyrke via kiosktilstand; uden kiosktilstand ingen skyder, kun hvordan man får den | Rettet: før en deaktiveret skyder |
| Automatisk dæmpning | kun en prøvevisning | kl. 21.00 sættes skærmen til 10 %, kl. 07.00 til dagsniveauet; tjek hvert 5. min, sendes aldrig to gange | Som før (2.1.5x) |
| Dagsniveau | – | det sidst valgte niveau om dagen; et niveau valgt mens skærmen er dæmpet gælder kun natten | Rettet: før blev natteniveauet dagens niveau kl. 07 |
| Skærmen holdes tændt | Screen Wake Lock i siden | kiosktilstandens »Keep screen on« i appen | Som før (appen ejer det) |
| Appens egen pauseskærm | – | skal være slået fra i kiosktilstand; Ro er pauseskærmen | Opsætning |
| Daglig genindlæsning kl. 04 | ja (kun `?kiosk=1`) | kun når HA serverer en nyere bundle, og kun når skærmen er i ro | Hul: kan sættes i kiosktilstandens planlagte genindlæsning |

## Fotoalbum

| Regel | Gammel UI | PodView nu | Status |
|---|---|---|---|
| Album | ét fast billede | det delte iCloud-album via integrationen | Ny (2.1.4x) |
| Hent fra iCloud | – | hvert 30. min kl. 07–22, første gang kl. 07 (indhentning efter natten) | Rettet: var hvert 15. min døgnet rundt |
| Om natten | – | aldrig (kl. 22–07 hentes intet, heller ikke når Ro åbner) | Rettet |
| Når Ro åbner | – | ét hent om dagen, hvis det seneste er mindst 5 min gammelt | Ny |
| »Hent nu« | – | henter med det samme, også om natten (et tryk er et ønske) | Som før |
| Seneste hent efter genstart | – | gemt (sammen med fejl og ventetid) i en lille fil for sig; en genstart henter ikke igen med det samme | Rettet: blev glemt |
| Fejl | – | venter 30 min, 1 t, 2 t (højst), eller Apples Retry-After | Rettet: var 15 min op til 4 t |
| Nyt billede til Ro | – | integrationens sensor skifter `revision`; panelet læser listen med det samme, og Ro viser det nye billede straks | Rettet: før næste 15-min-læsning og efter billedet på skærmen |
| Karrusel | – | 20 s pr. billede, 1,2 s overtoning, nyeste først, så tilfældigt uden gentagelse | Som før |

## Skærm og enhed

| Regel | PodView nu |
|---|---|
| Åbnes | med et tryk på uret i topbjælken; Ro lukker arket |
| »Hent nu« | »Henter …« mens det kører (knappen venter), derefter »N nye billeder«, »Ingen nye billeder« eller fejlen; klar igen med det samme |
| »Om skærmen« | en fold, lukket når arket åbner |
| Wi-Fi | kun når Companion-appen melder netværket (SSID-sensoren); ellers ingen række |
