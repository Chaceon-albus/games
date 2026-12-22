import { DurableObject } from 'cloudflare:workers'

// TODO: Admission, matches and broadcasts. The class exists so that its binding and migration are
// in place.
export class GomokuRoom extends DurableObject<Env> {}
