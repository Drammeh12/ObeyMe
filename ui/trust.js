// Shows the facts of this installation on the public data page.
(async () => {
  "use strict";
  const box = document.getElementById("here");
  try {
    const s = await (await fetch("/api/state")).json();
    const f = s.installation;
    const add = (tag, text, cls) => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; box.append(n); return n; };
    add("h2", "This installation");
    const runs = `${f.text.charAt(0).toLowerCase()}${f.text.slice(1)}${f.place ? ` (${f.place})` : ""}`;
    add("p", f.demo ? `It is a demonstration and runs ${f.location === "unknown" ? "where its operator chose" : runs}.` : f.location === "unknown" ? "Its operator has not stated where it runs." : `It runs ${runs}, so it may carry data up to Level ${f.maxLevel}.`);
    if (f.demo) add("p", "This is a demonstration: it uses made-up data, allows every level so the rules can be shown, and marks every receipt as a demonstration.", "small muted");
    add("p", s.shield && s.shield.connected ? "Its security events are watched by Lucent Shield." : "It is not connected to Lucent Shield yet.", "small muted");
    add("p", `ObeyMe ${s.version}`, "small muted");
    box.hidden = false;
  } catch { /* the page reads well without it */ }
})();
