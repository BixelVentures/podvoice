// The Home Assistant panel (custom_components/podvoice/frontend/podview-panel.js, loaded by podview-loader.js, which
// panel.py registers): the stylesheet (styles/app.css), the 1180×820 stage, then the element.
import '../styles/app.css';

import {installPanelDocument, runningBundle} from '../panel/document';
import {definePanel} from '../panel/element';
import {eveningLook} from '../panel/evening';
import {darkHours} from '../panel/Rest';
import {preloadScreens} from '../panel/screen-chunks';
import {installStage} from '../lib/ui/stage';

installStage();
// The rest of the page's code is on its way while Home Assistant and Hjem get ready, so no tap waits for it.
void preloadScreens().catch(() => undefined);
// The stylesheet's first frame already has the evening's ground (panel/evening.tsx keeps it from there).
document.documentElement.toggleAttribute('data-evening', eveningLook.on && darkHours());
// HA creates the element once this module has loaded: it waits for the stylesheet, so the first frame is styled.
await installPanelDocument(import.meta.url);
definePanel('podview-panel', runningBundle(import.meta.url));
