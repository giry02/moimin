import { browserSemanticSearchEndpoint, configuredPlanningAiEndpoint } from './planningAiService';
import { reportSampleMode } from './reportSample';

const serverEndpoint = configuredPlanningAiEndpoint(import.meta.env.VITE_PLANNING_AI_ENDPOINT);
const onDeviceEndpoint = import.meta.env.VITE_BROWSER_SEMANTIC_SEARCH === '1' ? browserSemanticSearchEndpoint : '';
export const planningAiAvailable = Boolean(serverEndpoint);
export const publicSearchAiEndpoint = (reportSampleMode ? '' : serverEndpoint) || onDeviceEndpoint;
export const placeSearchAiAvailable = Boolean(publicSearchAiEndpoint);
export const placeSearchActionLabel = placeSearchAiAvailable ? 'AI로 장소 찾기' : '조건으로 장소 추천받기';
