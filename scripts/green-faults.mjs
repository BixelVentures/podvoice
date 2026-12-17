// The morning review reads HA directly. Do not start a browser or make the wall appear online.
export function readFaults(base, token, Socket = WebSocket) {
  const url = new URL('/api/websocket', base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return new Promise((resolve, reject) => {
    const ws = new Socket(url);
    let done = false;
    const finish = (value, message) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      ws.close();
      if (message) reject(new Error(message));
      else resolve(value);
    };
    const fail = () => finish(null, 'Green svarede ikke med en gyldig fejloversigt.');
    const deadline = setTimeout(fail, 15000);
    ws.onclose = ws.onerror = fail;
    ws.onmessage = ({data}) => {
      try {
        const response = JSON.parse(data);
        if (response.type === 'auth_required') ws.send(JSON.stringify({type: 'auth', access_token: token}));
        if (response.type === 'auth_invalid') return fail();
        if (response.type === 'auth_ok') ws.send(JSON.stringify({type: 'podvoice/panel_fault_summary', id: 1}));
        if (response.type !== 'result' || response.id !== 1) return;
        if (response.error?.code === 'unauthorized') return finish(null, 'Fejloversigten kræver HA-administrator.');
        const result = response.result;
        if (!response.success || !Array.isArray(result?.groups) || !Array.isArray(result.activity)) return fail();
        finish(result);
      } catch { fail(); }
    };
  });
}
