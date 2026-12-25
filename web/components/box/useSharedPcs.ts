"use client";

// PCs other people shared with the signed-in user, and open invitations.
// Asked once a minute. My own PCs never wait for this.
import { useCallback, useEffect, useState } from "react";
import { sharedFromReply, type Invitation, type SharedBox } from "@/lib/boxMore";
import { storedPrivateVpsAddress } from "@/lib/privateVps";
import { sharedAskWay } from "@/lib/sharedAsk";
import { askAboutShared, asProblem } from "./boxWay";

export function useSharedPcs(token: string | null) {
  const [boxes, setBoxes] = useState<SharedBox[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [problem, setProblem] = useState("");
  // Set when nobody can be asked (a private server is saved in this browser).
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    if (!token) return;
    const got = sharedFromReply(await askAboutShared(token, { do: "for_me" }), Date.now());
    setBoxes(got.boxes);
    setInvitations(got.invitations);
  }, [token]);

  useEffect(() => {
    if (!token) { setBoxes([]); setInvitations([]); setLoaded(false); setNotice(""); return; }
    // Decide once, before the first request: with a private server saved, the
    // sign-in is never sent to this site, and nothing is asked every minute.
    const way = sharedAskWay(storedPrivateVpsAddress());
    if (way.kind === "none") { setBoxes([]); setInvitations([]); setNotice(way.sentence); setLoaded(true); return; }
    setNotice("");
    let gone = false;
    const once = () => { void load().catch(() => {}).finally(() => { if (!gone) setLoaded(true); }); };
    once();
    const again = setInterval(once, 60_000);
    return () => { gone = true; clearInterval(again); };
  }, [token, load]);

  /** Accept or decline an invitation, or stop using a shared PC. */
  const change = useCallback(async (what: "accept" | "unshare", id: string) => {
    if (!token) return;
    setProblem("");
    try {
      await askAboutShared(token, { do: what, id });
      await load();
    } catch (e) {
      setProblem(asProblem(e).message);
    }
  }, [token, load]);

  return { boxes, invitations, loaded, problem, notice, change };
}
