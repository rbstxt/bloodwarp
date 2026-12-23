import {handleApi} from './api.js';

// Static files are answered before this runs.
export default {fetch: handleApi};
