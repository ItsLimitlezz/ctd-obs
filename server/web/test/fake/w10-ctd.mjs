// Lane W10's fake CTD requests: CTD Relay as shipped in ctd-obs-plugin #76 (no cancel, no event; managed: true in
// Relay Pro Max refuses the changing requests), feeds and F6 sync groups with nudges, the vertical canvas and its
// stream output, and stream byte counters that move so bitrate can be measured. Fake values only: no real
// addresses, codes or tokens.

export default ({ state: st, vendorEvent }) => {
  const started = Date.now();
  const MANAGED = { ok: false, error: 'managed by Relay Pro' };
  const PROFILES = () => [{ id: 'p1', name: 'Sunday service', status: 'live', live: true }, { id: 'p2', name: 'Rehearsal', status: '' }];
  const nudge = () => st.sync.nudgeMs || 0;

  const streamStatus = () => {
    // about 6 Mb/s since the fake started, whoever asks and how often
    if (st.streaming) st.streamBytes = Math.round(((Date.now() - started) / 1000) * 750000);
    return {
      outputActive: st.streaming, outputReconnecting: false, outputTimecode: '00:00:05.000',
      outputCongestion: st.congestion || 0,
      outputBytes: st.streaming ? st.streamBytes : 1000, outputSkippedFrames: st.dropped !== undefined ? st.dropped : st.streaming ? 3 : 0,
      outputTotalFrames: st.streaming ? 1500 : 150,
    };
  };

  return {
    state: {
      feeds: [
        { sourceName: 'CTD cam A', state: 'LIVE', width: 1920, height: 1080, fps: 29.97, decoder: 'videotoolbox',
          latencyMs: 120, timecode: '10:00:00:00', timecodeLocked: true },
        { sourceName: 'CTD cam B', state: 'NO SIGNAL', width: 0, height: 0, fps: 0, decoder: '' },
      ],
      vertical: true, // a vertical canvas exists
      verticalStream: null, // null: never ran since OBS started; else 'live' | 'reconnecting' | 'stopped'
      verticalBytes: 0,
    },

    requests: {
      GetStreamStatus: streamStatus,
      GetOutputList: () => ({
        outputs: [
          { outputName: 'simple_stream', outputKind: 'rtmp_output', outputWidth: 1920, outputHeight: 1080, outputActive: st.streaming },
          ...(st.verticalStream ? [{ outputName: 'vertical_canvas_stream', outputKind: 'rtmp_output', outputWidth: 1080, outputHeight: 1920,
            outputActive: st.verticalStream === 'live' }] : []),
        ],
      }),
      GetOutputStatus: (d) => {
        if (d.outputName === 'simple_stream') return streamStatus();
        if (d.outputName !== 'vertical_canvas_stream' || !st.verticalStream) throw [600, 'No output was found'];
        const active = st.verticalStream !== 'stopped';
        if (active) st.verticalBytes = Math.round(((Date.now() - started) / 1000) * 400000); // about 3.2 Mb/s
        return {
          outputActive: active, outputReconnecting: st.verticalStream === 'reconnecting', outputTimecode: '00:00:05.000',
          outputBytes: st.verticalBytes, outputSkippedFrames: active ? 30 : 0, outputTotalFrames: active ? 1500 : 0,
        };
      },
    },

    vendor: {
      SetRelayServer: (d) => {
        if (st.relay.managed) return MANAGED;
        if (!d.server) return { ok: false, error: 'server is missing' };
        Object.assign(st.relay, { server: d.server, link: 'disconnected', pairingPending: false, pairingCode: '', approveUrl: '' });
        return { ok: true };
      },
      StartRelayPairing: () => {
        if (st.relay.managed) return MANAGED;
        if (!st.relay.server) return { ok: false, error: "set CTD Relay's address first" };
        // a re-pair keeps the old token (still connected) until the new code is approved
        Object.assign(st.relay, {
          link: st.relay.link === 'connected' ? 'connected' : 'pairing', pairingPending: true, pairingCode: 'K7Q2-9XMA',
          approveUrl: 'https://relay.example.invalid/approve',
        });
        return { ok: true };
      },
      DisconnectRelay: () => {
        if (st.relay.managed) return MANAGED;
        Object.assign(st.relay, { link: 'disconnected', pairingPending: false, pairingCode: '', approveUrl: '', profiles: [],
          profileId: '', message: '' });
        return { ok: true };
      },
      SetRelayProfile: (d) => {
        if (st.relay.managed) return MANAGED;
        if (!st.relay.profiles.some((p) => p.id === d.profileId)) return { ok: false, error: 'no such profile' };
        st.relay.profileId = d.profileId;
        return { ok: true };
      },
      GetFeeds: () => ({ feeds: st.feeds.map((f) => ({ ...f })) }),
      GetSyncGroups: () => ({
        groups: [{
          name: 'stage', mode: 'align', autoSync: false, live: st.streaming, pending: st.sync.pending ? 1 : 0,
          members: [
            { sourceName: 'CTD cam A', kind: 'timecode', state: 'locked', timecode: '10:00:00:00', delayMs: 0, reference: true,
              reason: '' },
            { sourceName: 'CTD cam B', kind: 'timecode', state: 'freewheel', lost: true, timecode: '', delayMs: 182,
              reference: false, reason: 'feed-offline' },
            { sourceName: 'Mic', kind: 'local', state: 'locked', delayMs: 120, nudgeMs: nudge(), reason: 'local',
              atLimit: Math.abs(nudge()) >= 5000, ...(st.sync.pending ? { pendingDelayMs: 140 } : {}) },
          ],
        }],
      }),
      NudgeSyncSource: (d) => {
        if (typeof d.nudgeMs !== 'number' || Math.abs(d.nudgeMs) > 5000) return { ok: false, error: 'nudgeMs is -5000 to 5000' };
        st.sync.nudgeMs = d.nudgeMs;
        return { ok: true };
      },
      GetProgramScenes: () => ({
        scenes: [
          { canvas: 'landscape', scene: st.program, sceneUuid: 'uuid-0', scenes: [], streaming: st.streaming,
            outputs: st.streaming ? [{ output: 'main', state: 'live', kind: 'stream' }] : [] },
          ...(st.vertical ? [{
            canvas: 'vertical', scene: 'Vertical Cam', sceneUuid: 'vuuid-0', scenes: [],
            streaming: st.verticalStream === 'live' || st.verticalStream === 'reconnecting',
            outputs: st.verticalStream ? [{ output: 'vertical_canvas_stream', state: st.verticalStream, kind: 'stream' }] : [],
          }] : []),
        ],
      }),
    },

    // tests: fake.plugins['w10-ctd'].<helper>()
    helpers: {
      // Relay Pro Max: the server linked OBS to its own Relay (no pairing on the page)
      linkSupervised() {
        Object.assign(st.relay, {
          managed: true, profileId: 'p1', link: 'connected', server: 'relay.internal.invalid', message: 'Connected',
          pairingPending: false, pairingCode: '', approveUrl: '', profiles: PROFILES(),
        });
      },
      // a CTD source's state changes (FeedStateChanged)
      setFeedState(sourceName, state) {
        const f = st.feeds.find((x) => x.sourceName === sourceName);
        const previous = f.state;
        f.state = state;
        vendorEvent('FeedStateChanged', { sourceName, path: sourceName, serverId: 'srv-fake', state, previous });
      },
      // Aitum Vertical's stream goes live, reconnects or stops (OutputStateChanged, canvas vertical)
      setVerticalStream(state) {
        const previous = st.verticalStream || 'stopped';
        st.verticalStream = state;
        vendorEvent('OutputStateChanged', { output: 'vertical_canvas_stream', canvas: 'vertical', state, previous });
      },
    },
  };
};
