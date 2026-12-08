// Just enough of Express's Router for src/routes/api.js to run inside the phone app.
function compile(path) {
  const keys = [];
  const re = new RegExp('^' + path.replace(/\/:(\w+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
  return { re, keys };
}

class Router {
  constructor() { this.stack = []; }
  _add(method, path, handlers) { this.stack.push({ method, ...(path ? compile(path) : {}), handlers: handlers.flat() }); return this; }
  get(p, ...h) { return this._add('GET', p, h); }
  post(p, ...h) { return this._add('POST', p, h); }
  patch(p, ...h) { return this._add('PATCH', p, h); }
  put(p, ...h) { return this._add('PUT', p, h); }
  delete(p, ...h) { return this._add('DELETE', p, h); }
  use(...h) { return this._add(null, null, h); }

  /** Runs the matching handlers; resolves once a response was sent, rejects on an unhandled error. */
  handle(req, res) {
    return new Promise((resolve, reject) => {
      res._resolve = resolve;
      const layers = this.stack;
      let li = 0;
      const nextLayer = (err) => {
        if (err) return reject(err);
        while (li < layers.length) {
          const layer = layers[li++];
          if (layer.method && layer.method !== req.method) continue;
          let params = {};
          if (layer.re) {
            const m = layer.re.exec(req.path);
            if (!m) continue;
            layer.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
          }
          req.params = params;
          let hi = 0;
          const nextHandler = (e) => {
            if (e === 'route') return nextLayer();
            if (e) return reject(e);
            const h = layer.handlers[hi++];
            if (!h) return nextLayer();
            try {
              const out = h(req, res, nextHandler);
              if (out && typeof out.catch === 'function') out.catch(reject);
            } catch (ex) { reject(ex); }
          };
          return nextHandler();
        }
        res.status(404).json({ error: 'Not found.' });
      };
      nextLayer();
    });
  }
}

export class Response {
  constructor() { this.statusCode = 200; this.headers = {}; this.body = undefined; this.done = false; }
  status(c) { this.statusCode = c; return this; }
  set(k, v) { this.headers[String(k).toLowerCase()] = v; return this; }
  setHeader(k, v) { return this.set(k, v); }
  type(t) { return this.set('content-type', t); }
  json(d) { return this._finish(d); }
  send(d) { return this._finish(d); }
  end() { return this._finish(undefined); }
  redirect(a, b) { this.statusCode = typeof a === 'number' ? a : 302; this.headers.location = b ?? a; return this._finish(undefined); }
  cookie() { return this; }
  clearCookie() { return this; }
  _finish(d) {
    if (!this.done) { this.done = true; this.body = d; this._resolve?.(); }
    return this;
  }
}

const express = { Router: () => new Router() };
export default express;
