/**
 * Who may use the GPU. The duel says when it starts and stops measuring, and every
 * other stage on the page leaves the GPU to it in between, so that nothing but the renderer under test is timed.
 */

export const DUEL_EVENT = 'flarelink:duel';

export interface DuelEventDetail {
    running: boolean;
}
