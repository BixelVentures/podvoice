// HA's src/entrypoints/custom-panel.ts (home-assistant/frontend 20261028.6), reduced but in HA's order: a classic
// script that registers on DOMContentLoaded, injects HA's body colour into the panel's document, loads the module with
// a <script type=module> and creates the element on its load event (which in WebKit fires before a top-level await in
// the module settles, so the element may exist before it is defined).
(function () {
  let panelEl;
  function setProperties(properties) {
    if (!panelEl) return;
    if ('setProperties' in panelEl) panelEl.setProperties(properties);
    else Object.keys(properties).forEach(key => { panelEl[key] = properties[key]; });
  }
  function initialize(panel, properties) {
    const style = document.createElement('style');
    style.innerHTML = 'body { margin: 0; background-color: var(--primary-background-color, #fafafa);'
      + ' color: var(--primary-text-color, #212121); }';
    document.head.appendChild(style);
    const config = panel.config._panel_custom;
    const script = document.createElement('script');
    script.async = true;
    script.type = 'module';
    script.onload = () => {
      panelEl = document.createElement(config.name);
      setProperties({panel, ...properties});
      document.body.appendChild(panelEl);
    };
    script.src = config.module_url;
    document.body.appendChild(script);
  }
  function ready() {
    window.parent.customPanel.registerIframe(initialize, setProperties);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, {once: true});
  else ready();
})();
