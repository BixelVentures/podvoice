# PodView: regler for tid, inaktivitet og nat

Alle regler for tid, inaktivitet, nat, lysstyrke og fotoalbum på vægskærmen, sammenlignet med den gamle UI
(`/private/tmp/pv-old`, commit 46842a91: `podview/ui/screen-lifecycle.js`, `answer-auto-return.js`,
`widget-view.js`). Tiderne gælder Europe/Copenhagen (HA's tidszone på Green).

Status: **Som før** = samme regel. **Rettet** = rettet i 2.1.67 eller senere (versionen står ved). **Ny** = fandtes ikke før.
**Ikke porteret** = gammel regel, der bevidst ikke er med, med begrundelse. **Hul** = mangler stadig, hører til et
andet spor.

## Ro og Hjem

| Regel | Gammel UI | PodView nu | Status |
|---|---|---|---|
| Ro efter inaktivitet | 3 min uden berøring | 3 min (`IDLE_MS`, Rest.tsx) | Som før |
| Hvad nulstiller ventetiden | pointer, touch, hjul, tast, scroll | pointerdown, touchstart, tast, hjul, scroll, synlighed | Som før |
| Ro venter mens … | alarm ringer, Svar læses, tekstfelt i fokus, siden skjult, finger nede, stemme aktiv, kommando undervejs, åben dialog | alarm ringer, tekstfelt i fokus, siden skjult | Rettet (se næste rækker) |
| Åben Svar holder Ro | ja | nej; Ro (om natten natskærmen) kommer også over Svar efter 3 min uden berøring | Rettet (2.1.72): Svar kunne holde væggen lys hele natten |
| Ro på en åben opskrift | (ingen opskrifter) | Ro venter 30 min i stedet for 3 (`RECIPE_IDLE_MS`) | Ny |
| Stemme aktiv holder Ro | ja | nej; et nyt svar og Svars tur tilbage starter ventetiden forfra | Ikke porteret: Voice PE er ikke i brug |
| Kommando undervejs holder Ro | ja | nej | Ikke porteret: en kommando låser aldrig skærmen (AGENTS.md); et ukendt udfald vises på skærmen bagefter |
| Åben dialog holder Ro | ja | nej; Ro lukker Skærm og enhed, når den kommer | Ikke porteret: et glemt ark må ikke holde skærmen tændt hele natten (Ro er den længere grænse) |
| Tre fingre på Hjem | ingen | Præcis tre fingre, der lander samlet (300 ms) og går mod højre (96 pt, eller et kast), åbner »Huset« (`three-fingers.ts`); på Huset går tre fingre mod venstre tilbage. Fra den tredje finger trykker, trækker, ruller og holder hånden intet andet. Ikke under Ro, en dialog, alarmen eller en samtale. Intet på Hjem fortæller om det | Ny (23. dec.): en teaser |
| Huset | (ingen) | Husets plan er en privat fil, der vælges i Home Assistant (PodVoice → Konfigurer → »Husets plan (fil)«) og hentes, når Huset åbnes. Den er aldrig i repoet eller i en log. Huset er tegnet i prikker: et rum gløder, når lyset er tændt i HA-rummet med samme navn (større prikker ved mere lys); uden præcis ét match eller et sikkert svar er det neutralt, aldrig et gæt. Væggene bag et rum står op med en tæt overkant, og dem foran ligger som en lav linje, uanset hvordan huset drejes (`house-walls.ts`); en fælles væg står kun én gang. Bilen står, hvor planen siger, når HA har en bil, der ikke kører; HA ved ikke, om den er hjemme, så det siges ikke. Én finger drejer, to zoomer, flytter og drejer om punktet mellem dem, et tryk går til et rum, et tryk ved siden af eller et dobbelttryk viser alt, og etagerne har egne knapper. Det kan ikke ses nedefra eller blive væk, og det hviler ved et hjørne. Intet kan tændes eller slukkes herfra. Hjem kommer af sig selv som på andre skærme | Ny (23. dec.) |
| Ro-knappen (måne) | Ro med det samme | Ro med det samme | Som før |
| Ud af Ro | et tryk: Hjem | tryk på billedet eller stryg op fra midten. Ved stryg følger Ro fingeren, Hjem skalerer ind fra 0,96 under den; slip over ¼ af højden eller kast op (> 0,5 pt/ms), ellers fjedrer Ro tilbage | 18. dec. Et tryk kræver, at fingeren bliver på samme sted uden at bladre eller afbryde et stryg. |
| Tryk på Ro | – | Tryk på billedet åbner Hjem med overtoning. Om natten er det det samme fra uret (23. dec.). Kortene beholder deres handlinger. Ingen bundstreg. | 18. dec. |
| Strøg nederst | – | et stryg, der begynder i de nederste 40 pt, er iPad'ens egen hjem-bevægelse og åbner aldrig | Ny |
| Stryg til siden | – | næste/forrige billede, følger fingeren; den slørede baggrund overtoner; billedets minut starter forfra | Ny |
| Skærmlæser og tastatur | – | en skjult »Åbn«-knap åbner Hjem | Ny |
| Ro kommer | overtoning | blød overtoning ned over Hjem (ingen hård overgang) | Som før |
| Musik holder Ro tilbage | nej (Ro viser musikkortet) | nej (Ro viser musikkortet) | Som før |
| Tilbage til Hjem fra en side | 60 s | 120 s, indstilling `idle_home_seconds` (0–3600, 0 = fra) | Som før (ejerens indstilling, standard 120 s) |
| Sider der bliver stående | musik, opskrifter, Svar | Svar, Opskrift, Find musik | Rettet: før gik alle sider hjem efter 120 s, også en opskrift midt i madlavningen |
| Hvad nulstiller turen hjem | pointer, touch, hjul, tast, scroll | pointerdown, touchstart, tast, hjul, scroll | Rettet (2.1.72): før kun tryk og tast |
| Turen hjem venter mens … | dialog åben, kommando undervejs, finger nede | en dialog eller et ark er åbent, en kommando er sendt og HA har ikke vist virkningen, en finger er nede (højst ét vindue mere) | Rettet (2.1.72): en »Lås op?« forsvandt midt i et valg |
| Et nyt stemmesvar åbner sig selv | når skærmen er fri | Nye visuelle svar kan åbne efter 1 s uden berøring, også over Ro og natskærmen. Er skærmen skjult, i brug eller dækket af en dialog, venter svaret op til 120 s. Derefter findes det kun i listen under Svar. Ingen prik eller genåbning af gamle svar ved opstart. | svar-present.tsx |
| Svar går selv tilbage | efter samtalen | Efter 20 s uden aktivitet går Svar tilbage til Ro eller den forrige side. Det gælder også manuelt åbnede svar. Berøring og nye svar starter tiden forfra. En aktiv samtale, et kort under opbygning, en alarm eller en åben dialog holder siden åben. | svar-present.tsx |
| Nye svar (kontakten på PodVoices egen side) | – | Til som standard (ejeren, 22. dec.). Fra: alt om Svar her er som før. Til: et svar er ét billede i fuld bredde, og alle svar på væggen vises sådan. Chad står nederst til højre, samme sted og lige stor på alle svar, også når han lytter, tænker og svarer; »Spørg videre« og hans ord står lige til venstre for ham, og knapperne står nederst til venstre. Intet i svaret ligger under ham. Er der tre knapper, og er der ikke plads til ordene, bliver de sidste til deres ikon. Gem kontakten, og væggen skifter ved næste svar eller besked fra PodVoice. Svarer PodVoice ikke, bliver det nye udseende stående. Himmelsvar har altid deres egen nat. | 22. dec., Chads plads 23. dec. (ejeren). SvarDetail.tsx, SvarScene.tsx, SvarList.tsx |
| Samtaler (Nye svar til) | – | Svar viser én liste over samtaler med Chad til højre; et tryk åbner samtalen som ét billede i fuld bredde. Nyeste først under I dag, I går, ugedagen den seneste uge og ellers datoen. En række har emnet, konklusionen (ikke hvis den er det samme), tidspunktet og »3 svar«, når der er mere end ét. Har samtalens første svar intet navn, bruges det næstes, ellers hvad der står i svaret; aldrig en afskåret sætning. »Det er I i gang med« står øverst i 12 timer. Fra: »Tidligere svar« som før | Ny (23. dec.). SvarList.tsx, svar-model.ts |
| Et nyt svar, nogen bruger, bliver stående | – | Et åbent nyt svar går tilbage efter 2 min uden berøring i stedet for 20 s. Er der valgt antal, taget et trin, sat flueben, peget på noget eller startet en timer, bliver det stående 30 min efter sidste valg, og mens timeren går (højst 2 t). Imens venter Ro. Chad og Tilbage lukker det som før. | 22. dec. svar-stay.ts, svar-use.ts |
| Knapper i et nyt svar | – | Timer, lys, musik og opskrift gør kun noget ved et tryk og går ad samme vej som på deres egen skærm. Findes rummet eller opskriften ikke, vises knappen ikke. En lås, en dør og bilen kan ikke styres herfra; »Se bilen« åbner bare siden. | 22. dec. SvarActions.tsx |
| Uret flytter sig (indbrænding) | 4 px pr. minut, 5 trin | 4 px pr. minut, 5 trin, 2 s glidning | Som før |

## Ro's kort

| Regel | Gammel UI | PodView nu | Status |
|---|---|---|---|
| Hvad Ro viser til venstre | alt, der er i gang: timer, robot (rengør, på vej hjem, pause, fejl, basearbejde), eget rums lys tændt, bil der lader | samme rækkefølge: timeren der slutter først (en alarm først), en timer til, robotten i gang, på vej hjem, på pause, i fejl eller i gang i basen (tømmer støvbeholder, vasker eller tørrer moppe), lyset tændt i rummet (aldrig rummets navn; samme fakta som Hjems Lys-kort), Teslaen der lader | Rettet (2.1.72): før kun ét kort |
| Køkkenuret | – | en timer med under en time tilbage (også på pause og færdig) står som én stor mørk flade med ring, navn, store tal og »Færdig kl.«; de andre kort står til højre over musikken. Uden forbindelse er tallene grå med »Ikke opdateret«. En time og derover er et almindeligt kort. Om natten gælder natskærmen | Ny (22. dec.) |
| Højst | ingen grænse (én timer) | 3 kort; det fjerde venter | Ny: Ro skal være rolig |
| Kun sande fakta | – | intet robot-basearbejde uden forbindelse, intet lyskort før rummets lamper er kendt eller uden forbindelse | Som før |
| »Netop færdig« (robot) | 5 min efter `complete` | ikke porteret: HA's vacuum melder aldrig `complete` | Ikke porteret |
| Musik og radio | højre side | højre side (uændret) | Som før |

## Nat

| Regel | Gammel UI | PodView nu | Status |
|---|---|---|---|
| Nattetid | 21–07 | 21–07 (Ro og dæmpning bruger samme tider) | Som før |
| Natskærm | sort, uret og vejret i dæmpet rødt, kun en kørende timer | sort, uret og vejret i dæmpet rødt, kun en kørende timer | Som før |
| Natskærm kun med Automatisk dæmpning | (ingen indstilling) | ja; slået fra beholder Ro dagens udseende | Ny |
| Aftenens farver | – | **Lagt væk (ejeren, 22. dec.): PodView er lys hele døgnet** (`eveningLook` i panel/evening.tsx). Når de er taget frem: hele PodView er varm og mørk i natskærmens tider (21–07) og lys resten af dagen; skiftet toner over på et sekund, også mens nogen ser på. Slået fra sammen med Natskærm. Timeren, alarmen og kampresultatet er også om aftenen den mørkeste flade, men varm (`data-darkest`); Svars tegninger beholder dagens farver (`data-daylight`). Farverne lægges ikke oven i dæmpningen: Green dæmper kun iPad'en, mens Ro vises | Ny (22. dec.) |
| Tryk om natten | viser Foto-Ro i 30 s; første tryk åbner intet | ét tryk på uret åbner Hjem. Et urørt Hjem bliver til uret efter 30 s (`NIGHT_IDLE_MS`). Er lamperne i skærmens rum slukket, lyser alt uden for Ro højst 20 %, aldrig svagere end Ro (`DARK_HOME`, wall_screen.py); tændes de, kommer dagens lys igen | Ejeren, 23. dec. |
| Stryg op om natten | – | åbner Hjem, som om dagen (et stryg er et ønske, et tryk kan være et uheld) | Ny |

## Lysstyrke og dæmpning

Webkiosk på en delt iPad bruger kun skærmens vågenlås, mens PodView vises i fuld skærm.
Den normale automatiske lås bevares. Efter afvist opstart uden brugeraktivering prøver PodView igen
ved første rigtige tryk. Et tryk skal samtidig udføre sin normale handling. En afvisning er synlig under uret.

Natskærmen er adskilt fra vågenlåsen. Fysisk dæmpning i webkiosk kræver et aktivt tilvalg på
den registrerede iPad, sensoren Kiosk Brightness og en Kiosk Mode-sensor, der viser fra.
Selve appens kiosk forbliver slået fra. Green kontrollerer igen før afsendelse.

Home Assistant har én regel for lyset (`wall_screen.py`), ens for begge slags kiosk. Kun iPad'ens egen måling
tæller som bevis; en afsendt besked gør ikke. Hele nætter med tabte og forsinkede beskeder, genstarter, automatisk
lysstyrke og skift fra telefonen spilles igennem i `tests/unit/test_wall_brightness_nights.py`.

| Regel | Gammel UI | PodView nu | Status |
|---|---|---|---|
| Lysstyrke-skyder | kun en prøvevisning | Ved natdæmpning med tilgængelig styring af iPad-lysstyrken. | Fysisk kontrol udestår |
| Ro i nattens timer | kun en prøvevisning | Skærmen står på præcis indstillingens lys, både op og ned, også mens et billede kigges på. Flytter noget lyset, sættes det tilbage. Svarer iPad'en ikke, prøves igen med voksende pauser hele natten | Ejeren, 22. dec. |
| Ud af Ro, morgen eller Natskærm fra | – | Lyset fra før kommer tilbage, medmindre nogen har valgt et andet. Overlever genindlæsning og genstart | Ejeren, 22. dec. |
| Om dagen på batteri (webkiosk) | – | Hjem uden berøring højst 50 %, Ro højst 30 %, aldrig op. Berøring eller strøm giver lyset tilbage; et lys valgt imens gælder til næste besøg | Som før |
| iPad'ens batteri i topbaren | – | Kun på iPad'en selv, og kun mens dens HA-app melder »Not Charging«: ur og dato glider 17 px til venstre i deres egen lomme, og et lille gråt batteri toner ind. Vejret eller den lille afspiller skubbes med i egen størrelse, så der altid er mindst 20 px til datoen; timeren rører sig ikke. Fra 10 % orange med tallet på datoens plads, fra 5 % rød. Sensorerne er dem, HA-appen selv har registreret for brugerens iPad, uanset hvad de hedder, og aldrig telefonens. Har appen ikke sendt noget i 75 min, vises det ikke; har brugeren flere iPads i Home Assistant, vises det kun på den, siden allerede er bundet til (»Dæmp iPad i Ro«). | Ny (23. dec.) wall-battery.ts |
| Vejrets sætning, mens en ny hentes | – | Den gamle bliver stående, men toner ned til 38 %, og »AI« bliver til »Opdaterer« med tre prikker. Kommer den nye, toner den ind med »AI«; kommer den ikke, står den gamle igen i fuld styrke. |
| Hvornår der sendes | – | Kun når PodView er fremme på iPad'en og har været det i 30 s. Siden siger selv farvel, når den lukkes. Hver iPad har sin egen hukommelse, så en andens iPad aldrig rører væggens lys. En lukket app får intet, før den er tilbage | Som før |
| Skærmen holdes tændt | Screen Wake Lock i siden | Screen Wake Lock kun i synlig webkiosk, også i Ro. Frigives ved appskift og navigation væk. | Separat fra native kiosk |
| Appens egen pauseskærm | – | skal være slået fra i kiosktilstand; Ro er pauseskærmen | Opsætning |
| Daglig genindlæsning kl. 04 | ja (kun `?kiosk=1`) | kun når HA serverer en nyere bundle, og kun når skærmen er i ro | Hul: kan sættes i kiosktilstandens planlagte genindlæsning |

## Kø i Find musik

| Regel | PodView nu |
|---|---|
| Før og nu | én liste i den rækkefølge, sangene høres: hørte sange øverst (dæmpede), den, der spiller (grå flade), og det, der kommer. Ingen numre og ingen tekst om, hvor en sang kommer fra (ejeren, 23. dec.) |
| »Nu« står øverst | når Kø åbnes, er sangen, der spiller, den første række; underkanten af den sidst hørte skimtes over den. Træk listen ned for at se de hørte, den nyeste nærmest. Når næste sang begynder, glider listen én række op; efter et tryk langt nede glider den, når sangen spiller |
| Listen flytter sig aldrig | under en finger, eller mens nogen læser længere oppe eller nede. Så skifter kun markeringen plads, og listen går hjem efter 20 s ro, eller når Kø åbnes igen |
| Hørte sange | dem, PodConnect har hørt i rummet (højst 20); den nærmeste er den, »Forrige« spiller. Et tryk spiller sangen igen, og sange, nogen har sat i kø, bliver. Sange, der blev sprunget over, er ikke hørt og står der ikke. En ældre PodConnect fortæller det ikke: så er der ingen |
| Listens navn | læses for sig, kun mens Kø er fremme, og kun til »…«; højst én gang pr. liste og profil på 15 min (kom der intet svar, tidligst igen efter 2 min); rækkerne venter aldrig på det |
| »…« på en række | »Afspil nu«, »Afspil som næste«, »Gå til playlisten/albummet« og »Gå til kunstneren« (en søgning, aldrig et afspil). Kun det, der kan lade sig gøre, vises, og valgene flytter sig ikke, mens menuen er åben. Sangen, der spiller, har kun de to »Gå til« |
| »Afspil som næste« | ét tryk giver højst én tilføjelse; et svar, der ikke kom, siges og sendes aldrig igen af sig selv. Findes ikke på den næste sang eller på en sang, nogen har sat i kø |
| Dobbelttryk | på »…« eller et valg tæller som ét tryk (350 ms), så det aldrig rammer en sang nedenunder |
| Tilbage | en side åbnet fra Kø fører tilbage til Kø; højst én side af hver slags i vejen tilbage |
| Listen, der spiller | dens side siger »Start forfra« i stedet for »Afspil alle« |
| Favoritter | findes ikke (ejeren, 23. dec.) |

## Den tomme afspiller

| Regel | PodView nu |
|---|---|
| Standard og gæster | én Spotify-konto er skærmens Standard, de andre er gæster (»Hvis Spotify?« i Find musik). Et valg stopper aldrig musik og gælder fra næste start. Efter 30 min uden musik er det Standard igen. Standard vælges kun på iPad'en, aldrig på en computer. Kan Standard ikke logge ind, bruges den første konto imens, og siden siger det. Er en kontos login udløbet, står der »<navn>s Spotify skal logges ind igen« ved afspilleren, i listerne og på rækken (ejeren, 23. dec.) |
| Nogen tager musikken med | hører gæsten videre et andet sted, er skærmen på sin Standard igen, og én række øverst siger »<navn> hører musik et andet sted« · »Fortsæt her · fra 2:31«. Det er sangen, som den blev forladt hjemme: tiden står stille, og hvad de hører eller gør bagefter, ændrer intet. Et tryk spiller den på Standard; deres musik røres aldrig, og intet starter af sig selv. Kan Standard ikke åbne listen, spilles køkkenets næste sange, ellers siges det. Rækken går væk ved trykket, efter 30 min, når noget spiller hjemme, når nogen vælger anden musik, eller når profilen fjernes eller logges ud (ejeren, 23. dec.) |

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

## Teslaens nøgler

| Regel | PodView nu |
|---|---|
| »Lås op«, »Åbn bagagerum« og »Luk bagagerum« | holdes nede i 1,2 s (ejeren, 23. dec.: »Vælg hold inde for Tesla«). Knappen bliver lys under fingeren, får en ring udenom og fyldes fra venstre. Fuld: sendt én gang; fingeren må slippe, og bliver den liggende, sendes intet mere |
| »Lås« | et almindeligt tryk |
| Et kort tryk | knappen siger »Hold nede«; intet er sendt |
| Sender intet | fingeren slipper før tid, glider mere end 24 px, får selskab af en finger til, er en håndflade (»Brug én finger«), afbrydes af iPad'en, eller løftes mens siden står stille; en alarm eller et spørgsmål over knappen; intet svar fra integrationen |
| Integrationens to trin | når fingeren lægges, spørges der om lov (HA's egne data; bilen kontaktes og vækkes ikke). Når knappen er fuld, sendes bekræftelsen |
| Et tidligere ønske, bilen ikke har bekræftet | spørgsmålet som før; et hold svarer ikke på det |
| VoiceOver og tastatur | spørgsmålet som før |
| »Sørg for at ingen står ved bilen.« | står i bilens felt (og på linjen øverst), mens bagagerummets nøgle holdes, og til bilen har svaret; vækkes den, står der »Vækker bilen …« |
| Den prikkede bil | blinker to gange, når bilen er låst op, og én gang, når den er låst; bagklappen går op og i. Altid først når bilen har svaret |
| Rolig bevægelse | fyldet kommer i seks trin, og knappen vokser ikke |

## Skærm og enhed

| Regel | PodView nu |
|---|---|
| Åbnes | med et tryk på uret i topbjælken; Ro lukker arket |
| »Hent nu« | »Henter …« mens det kører (knappen venter), derefter »N nye billeder«, »Ingen nye billeder« eller fejlen; klar igen med det samme |
| »Om skærmen« | en fold, lukket når arket åbner |
| Batteri | under »Om skærmen«: »84 % · på batteri« eller »84 % · i strøm«. Ellers hvorfor det ikke vides: »iPad'en sender ikke batteri til Home Assistant« (sensoren er slået fra i HA-appen), »Intet nyt fra iPad'en siden 14.32«, »Flere iPads på samme bruger i Home Assistant«, »Ingen iPad på denne bruger i Home Assistant«, »Vises kun i Home Assistant-appen på en iPad« eller »Ikke oplyst« uden forbindelse |
| Wi-Fi | kun når Companion-appen melder netværket (SSID-sensoren); ellers ingen række |
| »Version« holdt i 1 s | åbner den skjulte prøveside »Håndstyring« (panel/hand/). Kameraet tænder først med »Tænd kamera« og slukker, når siden lukkes, PodView forlades, Ro begynder, Chad bruger mikrofonen, eller der ikke har været en hånd i 3 min. En hånd foran kameraet holder Ro tilbage. Intet billede gemmes eller sendes |
