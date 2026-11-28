// Jedno miejsce, w ktorym dolaczaja sie nowe moduly serwera (server/extras/*).
// Dodajesz plik z routerem Express i jedna linijke tutaj.

import system, { SERVER_VERSION, MIN_DESKTOP_VERSION } from './system.js';
import documents from './documents.js';
import audit from './audit.js';
import agent from './agent.js';
import approvals from './approvals.js';
import textops from './textops.js';
import voiceux from './voiceux.js';
import macros from './macros.js';
import mailtriage from './mailtriage.js';
import './briefplus.js';
import insights from './insights.js';
import remote from './remote.js';
import profiles from './profiles.js';
import music from './music.js';
import greeting from './greeting.js';
import visionplus from './visionplus.js';
import agentlearn from './agentlearn.js';
import life from './life.js';
import fitness from './fitness.js';
import hevy from './hevy.js';
import kawa from './kawa.js';
import earth from './earth.js';
import night from './night.js';
import holodesk from './holodesk.js';
import board from './board.js';
import printq from './printq.js';
import suggest from './suggest.js';
import graphmem from './graphmem.js';
import phonecam from './phonecam.js';
import backupplus from './backupplus.js';
import studio from './studio.js';
import bundle from './bundle.js';

export const extraRouters = [fitness, hevy, kawa, earth, night, holodesk, board, printq, system, documents, audit, agent, approvals, textops, voiceux, macros, mailtriage, insights, remote, profiles, music, greeting, visionplus, agentlearn, life, suggest, graphmem, phonecam, backupplus, studio, bundle];
export { SERVER_VERSION, MIN_DESKTOP_VERSION };
