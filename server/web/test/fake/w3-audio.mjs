// Lane W3's mock: the audio requests behind the Audio Mixer and Advanced Audio Properties, plus the CTD plugin's
// GetInputMono / SetInputMono (obs-websocket itself has no mono request). Test helpers: fake.plugins['w3-audio'].

// the per-input audio properties OBS keeps
const audioDefaults = () => ({
  balance: 0.5,
  syncOffset: 0,
  monitor: 'OBS_MONITORING_TYPE_NONE',
  tracks: { 1: true, 2: false, 3: false, 4: false, 5: false, 6: false },
  mono: false,
});

export default ({ state, emit, vendorEvent }) => {
  for (const i of state.inputs) if (i.audio) Object.assign(i, { ...audioDefaults(), ...i });
  // a fresh profile's audio settings
  for (const p of Object.values(state.profiles || {})) {
    p['Audio/SampleRate'] ??= '48000';
    p['Audio/ChannelSetup'] ??= 'Stereo';
  }
  const refuse = new Set(); // request types to refuse once
  const find = (name) => state.inputs.find((i) => i.inputName === name);
  // an input that has audio, or OBS's "not found" / "doesn't support audio" errors
  const audioInput = (name) => {
    const i = find(name);
    if (!i) throw [600, 'No input was found'];
    if (!i.audio) throw [604, 'The specified input does not support audio'];
    return i;
  };
  const guard = (type, fn) => (d) => {
    if (refuse.delete(type)) throw [500, 'refused'];
    return fn(d);
  };
  const monoSupported = () => {
    if (!state.monoSupported) throw [100, 'No such vendor request'];
  };

  return {
    state: { monoSupported: true },
    requests: {
      SetInputVolume: guard('SetInputVolume', (d) => {
        const i = audioInput(d.inputName);
        if (!(d.inputVolumeDb >= -100 && d.inputVolumeDb <= 26)) throw [402, 'inputVolumeDb is out of range'];
        i.volumeDb = d.inputVolumeDb;
        emit('InputVolumeChanged', { inputName: i.inputName, inputVolumeDb: i.volumeDb });
      }),
      SetInputMute: (d) => {
        const i = audioInput(d.inputName);
        i.muted = !!d.inputMuted;
        emit('InputMuteStateChanged', { inputName: i.inputName, inputMuted: i.muted });
      },
      SetInputName: (d) => {
        const i = find(d.inputName);
        if (!i) throw [600, 'No input was found'];
        if (find(d.newInputName)) throw [601, 'A source with that name already exists'];
        i.inputName = d.newInputName;
        emit('InputNameChanged', { oldInputName: d.inputName, inputName: d.newInputName });
      },
      GetInputAudioBalance: (d) => ({ inputAudioBalance: audioInput(d.inputName).balance }),
      SetInputAudioBalance: guard('SetInputAudioBalance', (d) => {
        const i = audioInput(d.inputName);
        if (!(d.inputAudioBalance >= 0 && d.inputAudioBalance <= 1)) throw [402, 'inputAudioBalance is out of range'];
        i.balance = d.inputAudioBalance;
        emit('InputAudioBalanceChanged', { inputName: i.inputName, inputAudioBalance: i.balance });
      }),
      GetInputAudioSyncOffset: (d) => ({ inputAudioSyncOffset: audioInput(d.inputName).syncOffset }),
      SetInputAudioSyncOffset: guard('SetInputAudioSyncOffset', (d) => {
        const i = audioInput(d.inputName);
        if (!(d.inputAudioSyncOffset >= -950 && d.inputAudioSyncOffset <= 20000)) throw [402, 'inputAudioSyncOffset is out of range'];
        i.syncOffset = d.inputAudioSyncOffset;
        emit('InputAudioSyncOffsetChanged', { inputName: i.inputName, inputAudioSyncOffset: i.syncOffset });
      }),
      GetInputAudioMonitorType: (d) => ({ monitorType: audioInput(d.inputName).monitor }),
      SetInputAudioMonitorType: (d) => {
        const i = audioInput(d.inputName);
        i.monitor = d.monitorType;
        emit('InputAudioMonitorTypeChanged', { inputName: i.inputName, monitorType: i.monitor });
      },
      GetInputAudioTracks: (d) => ({ inputAudioTracks: { ...audioInput(d.inputName).tracks } }),
      SetInputAudioTracks: guard('SetInputAudioTracks', (d) => {
        const i = audioInput(d.inputName);
        for (const [k, v] of Object.entries(d.inputAudioTracks || {})) {
          if (!(k in i.tracks)) throw [402, 'No such track'];
          i.tracks[k] = !!v;
        }
        emit('InputAudioTracksChanged', { inputName: i.inputName, inputAudioTracks: { ...i.tracks } });
      }),
    },
    vendor: {
      GetInputMono: (d) => {
        monoSupported();
        return { ok: true, mono: audioInput(d.inputName).mono };
      },
      SetInputMono: (d) => {
        monoSupported();
        const i = audioInput(d.inputName);
        i.mono = !!d.mono;
        vendorEvent('InputMonoChanged', { inputName: i.inputName, mono: i.mono });
        return { ok: true };
      },
    },
    helpers: {
      // n more audio inputs ("Audio 1" …), announced the way OBS does
      addAudioInputs(n, prefix = 'Audio') {
        for (let k = 1; k <= n; k++) {
          const inputName = `${prefix} ${k}`;
          state.inputs.push({ inputName, inputKind: 'ffmpeg_source', volumeDb: -(k % 12), muted: false, audio: true, ...audioDefaults() });
          emit('InputCreated', { inputName, inputKind: 'ffmpeg_source' });
        }
      },
      // one InputVolumeMeters event for every audio input: magnitude / peak as multipliers (not dB)
      metersAll({ magnitude = 0.2, peak = 0.4, channels = 2 } = {}) {
        emit('InputVolumeMeters', {
          inputs: state.inputs.filter((i) => i.audio).map((i) => ({
            inputName: i.inputName,
            inputLevelsMul: Array.from({ length: channels }, () => [magnitude, peak, peak]),
          })),
        });
      },
      // refuse the next request of this type, once
      failNext: (type) => refuse.add(type),
      setMonoSupported: (yes) => (state.monoSupported = !!yes),
    },
  };
};
