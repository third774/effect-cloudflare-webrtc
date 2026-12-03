// partytracks@0.0.56: only the PartyTracks class (push and pull).
import { PartyTracks } from "../../../partytracks/src/client/PartyTracks";
(globalThis as Record<string, unknown>).partytracks = PartyTracks;
