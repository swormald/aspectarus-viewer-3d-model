# 3D model viewer

An [Aspectarus](https://github.com/swormald/aspectarus) viewer for 3D models made of named parts. Rotate or pan a
model, find and select its parts, and fade parts to see and click what is behind them.

It accepts `aspectarus.glb-model.v1`: each record is one model, a self-contained GLB 2 file plus a list of its parts.
Models over 20 MB load only when you ask for them.

- `viewer/index.html` – demo with a small sample model, `body.glb`
- `viewer/src/` – source, using [three.js](https://threejs.org) (MIT)
- `viewer/viewer.js` – built from `viewer/src/`; commit it after every change

## Develop

    npm ci
    npm run dev      # demo on http://localhost:8000, rebuilt on every change
    npm run build    # writes viewer/viewer.js

## License

[GPL-3.0](LICENSE). A repo that copies this code must use the same license.
