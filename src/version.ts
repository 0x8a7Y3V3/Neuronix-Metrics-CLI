/** Replaced at build time with the version in package.json. */
declare const __NEURONIX_VERSION__: string | undefined;

export const VERSION: string = typeof __NEURONIX_VERSION__ === "string" ? __NEURONIX_VERSION__ : "0.0.0-dev";
