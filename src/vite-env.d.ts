/// <reference types="vite/client" />

/** La página de las skins .wmz compilada en un solo texto (ver vite.config.ts). */
declare module "virtual:wmz-page" {
  const code: string;
  export const hash: string;
  export default code;
}
