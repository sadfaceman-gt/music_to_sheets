# stem-test

Runs the same HT-Demucs ONNX model and demucs-web JS pipeline the website will use, with onnxruntime-node (CPU).

```
npm install
curl -L -o htdemucs_embedded.onnx https://huggingface.co/timcsy/demucs-web-onnx/resolve/main/htdemucs_embedded.onnx
node separate.mjs htdemucs_embedded.onnx "../../test/Meghan Trainor - No.mp3" "../../test/stems/Meghan Trainor - No"
```

Options: `--start <s> --duration <s>` separate a clip (seconds); `--threads <n>` (default 10). The input may be an mp3
or a 16-bit PCM WAV, such as the app's stored 44.1 kHz stereo copy; the clip that was separated is written to
`<outDir>/input.wav` next to the stems.

The browser parity check (`tests/e2e/separation-parity.local.spec.ts`, local only) compares the app's stems with this
tool's on 30 s of "No" from 60 s. Make that reference from the app's own WAV (the spec writes it to
`test/stems-ref/no-60-30/app-input.wav`), not from the mp3: the browser decodes the mp3 slightly differently (about
33 dB apart), which alone costs the stems their 30 dB.

```
node separate.mjs ../../test/htdemucs_embedded.onnx ../../test/stems-ref/app-input-60-30.wav ../../test/stems-ref/no-60-30 --threads 6
```

A model with one input is run as a 'waveform' model (mix [1,2,N] -> stems [1,S,2,N], e.g. HT-Demucs 6) through
demucs-web's segment loop and cross-fade without the spectrogram, writing all S stems (names from `--stems a,b,...`,
else HT-Demucs 6's order drums, bass, other, vocals, guitar, piano for 6 stems). The HT-Demucs 6 parity reference
(M3b cycle 10; `MTS_MODEL=htdemucs6` in the parity spec):

```
node separate.mjs ../../test/htdemucs_6s_webgpu.onnx ../../test/stems-ref/app-input-60-30.wav ../../test/stems-ref/no-60-30-6s --threads 6
```

That made 6 segments of 30 s in 24 s on 6 threads (2026-11-29); the stems sum to the mix within 21.2 dB.

Model SHA-256 (2026-11-21): e5e425c17683f163a472462eb5f5a4ffcd11c31858d57fbd0833b012d8b88077
