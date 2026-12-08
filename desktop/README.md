# Escritorio (Electron)

Este proyecto es **primero una aplicación web**. El empaquetado de escritorio (Electron)
vive aquí, separado del `package.json` raíz, para que el repositorio se pueda compilar y
publicar como web sin arrastrar la cadena de herramientas de escritorio.

## Qué se movió y qué no

- **Se movió:** las dependencias `electron`, `electron-builder`, `@electron/notarize`,
  `electron-log`, `electron-store` y `electron-updater`, y los comandos `electron:*`.
- **No se movió:** nada del código. Siguen en su sitio `electron/`, `vite-electron.config.ts`,
  `electron-builder.yml` y `scripts/electron-dev.mjs`. La app web (`app/`) no cambia.

## Cómo empaquetar para escritorio

Los comandos conservan las mismas rutas relativas que antes, así que se ejecutan
**desde la raíz del repositorio**, añadiendo al PATH los binarios de esta carpeta:

```bash
pnpm --dir desktop install

# desde la raíz del repositorio
PATH="$PWD/desktop/node_modules/.bin:$PATH" pnpm run electron:build:mac
PATH="$PWD/desktop/node_modules/.bin:$PATH" pnpm run electron:build:win
PATH="$PWD/desktop/node_modules/.bin:$PATH" pnpm run electron:build:linux
```

Los scripts equivalentes también están en `desktop/package.json` para referencia.

## Nota

La compilación de escritorio (instaladores `.dmg`, `.exe`, `.AppImage`) no está soportada
por el entorno de publicación de AppJet, que solo construye y publica la aplicación web.
