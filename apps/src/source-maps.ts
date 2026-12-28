import { setSourceMapsSupport } from 'node:module';

/**
 * Errors name the `.ts` file and its line, in the logs and in Sentry, instead of the
 * compiled `dist/*.js`. The maps are in the image, so nothing is sent to Sentry at build
 * and no token is needed. Only for our own files: those of `node_modules` cost memory.
 */
setSourceMapsSupport(true, { nodeModules: false, generatedCode: false });
