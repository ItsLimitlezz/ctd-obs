// Settings → Stream: where the stream goes (GetStreamServiceSettings / SetStreamServiceSettings).
// The stream key is masked and shown only while "Hold to show" is held; it is never logged or put in a toast.

import { Form, h, note, selectField, textField, secretField, checkField, maybeVendor } from './settings-kit.js';

const RTMP_URL = /^(rtmps?|srt|rist):\/\/[^\s/]+/i;
const HTTP_URL = /^https?:\/\/[^\s/]+/i;

export async function buildStream(ctx, env) {
  const obs = ctx.obs;
  const r = await obs.call('GetStreamServiceSettings');
  const type = r.streamServiceType;
  const settings = r.streamServiceSettings || {};
  // named services (rtmp_common: Twitch, YouTube…) and their servers come from OBS's services list, through the CTD
  // plugin's Properties schema for that service (its server list refills for the chosen service, as in OBS)
  const named = async (service) => {
    const sr = await maybeVendor(obs, 'GetPropertiesSchema', { target: 'service', kind: 'rtmp_common', settings: service ? { service } : {} }).catch(() => null);
    if (!sr || sr.ok === false || !Array.isArray(sr.properties)) return null;
    const list = (name) => ((sr.properties.find((p) => p.name === name) || {}).items || []).filter((i) => i.enabled !== false);
    return { services: list('service').map((i) => String(i.value)), servers: list('server').map((i) => [String(i.value), i.name]) };
  };
  const namedNow = await named(type === 'rtmp_common' ? settings.service : '');

  const form = new Form(env.onChange);
  const body = h('div', { class: 'w4-section-body' });

  const known = type === 'rtmp_custom' || type === 'whip_custom' || type === 'rtmp_common';
  if (env.supervised) {
    body.append(
      note('Relay Pro Max: this server streams to the CTD Relay running next to it, and CTD Relay sends the show on ' +
        'to your destinations. Change where the show goes in Relay Pro, not here.', 'info'),
      readOnly('Service', describe(type, settings)),
    );
    return { form, el: body, alwaysLocked: 'Set by Relay Pro', apply: async () => {} };
  }
  if (!known) {
    body.append(
      readOnly('Service', describe(type, settings)),
      note('This stream target is set by a plugin (for CTD Relay, pick the profile in the CTD Relay panel). ' +
        'Choose a custom server below to stream somewhere else instead.', 'info'),
    );
  }

  const typeOptions = [['rtmp_custom', 'Custom (RTMP, RTMPS, SRT, RIST)'], ['whip_custom', 'WHIP']];
  // a named service is the value "svc:<name>"
  const startValue = type === 'rtmp_common' && namedNow ? `svc:${settings.service || ''}` : type;
  if (namedNow) typeOptions.push(...namedNow.services.map((n) => [`svc:${n}`, n]));
  else if (type === 'rtmp_common') typeOptions.unshift(['rtmp_common', settings.service || 'Streaming service']);
  if (!known) typeOptions.unshift([type, describe(type, settings)]);
  const service = selectField(form, {
    key: 'type', label: 'Service', value: startValue, options: typeOptions, testid: 'stream-type',
    help: namedNow
      ? 'Pick your platform, or Custom to type an address yourself.'
      : 'Picking another named service (Twitch, YouTube…) by name needs a CTD OBS update; use its RTMP address with Custom for now.',
  });
  const isNamed = () => service.get().startsWith('svc:');
  const isType = (...t) => () => t.includes(service.get()) || (t.includes('rtmp_common') && isNamed());
  const server = textField(form, {
    key: 'server', label: 'Server', value: settings.server || '', testid: 'stream-server',
    show: () => ['rtmp_custom', 'whip_custom'].includes(service.get()) || (service.get() === 'rtmp_common' && !namedNow),
    placeholder: 'rtmp://live.example.com/app',
    help: 'The ingest address your platform gives you, for example rtmp://a.rtmp.youtube.com/live2.',
    validate: (v) => {
      const t = service.get();
      if (t === 'rtmp_common') return v ? '' : 'Type the server address.';
      if (t === 'whip_custom') return HTTP_URL.test(v.trim()) ? '' : 'A WHIP server starts with https:// (or http://).';
      return RTMP_URL.test(v.trim()) ? '' : 'Start the server with rtmp://, rtmps://, srt:// or rist://.';
    },
  });
  // the named service's servers, refilled when another service is picked
  const namedServer = selectField(form, {
    key: 'namedServer', label: 'Server', testid: 'stream-named-server', show: isNamed,
    value: type === 'rtmp_common' ? settings.server || '' : '', options: namedNow ? namedNow.servers : [],
    help: 'The platform\'s ingest server. "Auto" picks the nearest one.',
    validate: (v) => (isNamed() && !v ? 'Pick a server.' : ''),
  });
  service.el.querySelector('select').addEventListener('change', async () => {
    if (!isNamed()) return;
    const pick = service.get().slice(4);
    const next = await named(pick);
    if (!next || service.get() !== `svc:${pick}`) return;
    const cur = namedServer.get();
    namedServer.setOptions(next.servers, next.servers.some(([v]) => v === cur));
    form.refresh();
  });
  const key = secretField(form, {
    key: 'key', label: 'Stream key', value: settings.key || '', testid: 'stream-key', show: isType('rtmp_custom', 'rtmp_common'),
    help: 'Keep it secret: anyone with the key can stream to your channel.',
    validate: (v) => (/\s/.test(v) ? 'A stream key has no spaces.' : ''),
  });
  const bearer = secretField(form, {
    key: 'bearer_token', label: 'Bearer token', value: settings.bearer_token || '', testid: 'stream-bearer', show: isType('whip_custom'),
    help: 'Only if your WHIP server asks for one.',
  });
  const useAuth = checkField(form, {
    key: 'use_auth', label: 'Use authentication', value: !!settings.use_auth, testid: 'stream-auth', show: isType('rtmp_custom'),
    help: 'For servers that ask for a user name and password as well as the key.',
  });
  const user = textField(form, {
    key: 'username', label: 'User name', value: settings.username || '', testid: 'stream-user',
    show: () => service.get() === 'rtmp_custom' && useAuth.get(),
  });
  const pass = secretField(form, {
    key: 'password', label: 'Password', value: settings.password || '', testid: 'stream-pass',
    show: () => service.get() === 'rtmp_custom' && useAuth.get(),
  });
  for (const f of [service, server, namedServer, key, bearer, useAuth, user, pass]) body.append(f.el);
  form.refresh();

  async function apply() {
    if (isNamed()) {
      const name = service.get().slice(4);
      const next = type === 'rtmp_common' && settings.service === name ? { ...settings } : {};
      Object.assign(next, { service: name, server: namedServer.get(), key: key.get().trim() });
      await obs.call('SetStreamServiceSettings', { streamServiceType: 'rtmp_common', streamServiceSettings: next });
      return;
    }
    const t = service.get();
    const next = t === type ? { ...settings } : {};
    if (t === 'rtmp_common') Object.assign(next, { server: server.get().trim(), key: key.get().trim() });
    if (t === 'rtmp_custom') {
      Object.assign(next, { server: server.get().trim(), key: key.get().trim(), use_auth: useAuth.get() });
      if (useAuth.get()) Object.assign(next, { username: user.get(), password: pass.get() });
    }
    if (t === 'whip_custom') Object.assign(next, { server: server.get().trim(), bearer_token: bearer.get().trim() });
    await obs.call('SetStreamServiceSettings', { streamServiceType: t, streamServiceSettings: next });
  }

  return { form, el: body, apply, lockWhile: (live) => live.streaming };
}

function describe(type, settings) {
  if (type === 'rtmp_custom') return 'Custom';
  if (type === 'whip_custom') return 'WHIP';
  if (type === 'rtmp_common') return settings.service || 'Streaming service';
  return settings.service || type || 'Unknown';
}

function readOnly(label, value) {
  return h('div', { class: 'w4-field' }, h('span', { class: 'w4-label' }, label), h('p', { class: 'w4-readonly' }, value));
}
