// Cloud layer: Google sign-in (Firebase Auth) + per-user storage (Cloud Firestore).
//
// Layout in Firestore:
//   users/{uid}                  { subjects: [...], settings: {...} }
//   users/{uid}/months/{YYYY-MM} { sessions: { <sessionId>: {...}, ... } }
//   requests/{uid}               { email, name, status, createdAt }  (access requests)
//   cards/{uid}                  { name, photo, day, week, total, all, streak, studying }
//                                what others see about a person who joined Community
//   friends/{uidA_uidB}          { users: [uidA, uidB], from, status, createdAt }
//
// Sessions are grouped by month so loading a year costs ~12 reads, and each session
// is its own map key so two devices adding sessions never overwrite each other.

import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signOut
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, collection, onSnapshot, writeBatch, deleteField,
  setDoc, updateDoc, deleteDoc, serverTimestamp, query, where,
  waitForPendingWrites, terminate, clearIndexedDbPersistence
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

const app = initializeApp(window.FIREBASE_CONFIG);
const auth = getAuth(app);
const db = initializeFirestore(app, {
  // Keeps an offline copy: changes made without internet are sent later.
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});

export function watchUser(callback) {
  return onAuthStateChanged(auth, callback);
}

export function signIn() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return signInWithPopup(auth, provider);
}

// Resolves true once everything is on the server, false if that takes too long.
export function flush(timeoutMs) {
  return Promise.race([
    waitForPendingWrites(db).then(() => true, () => false),
    new Promise((resolve) => setTimeout(() => resolve(false), timeoutMs))
  ]);
}

export async function leave() {
  await signOut(auth);
  // Remove the offline copy so the next person on this computer can't read it.
  try {
    await terminate(db);
    await clearIndexedDbPersistence(db);
  } catch (e) { /* another tab still has it open */ }
}

// ---- access requests ----

// Reports this person's own request: null, "pending", "approved" or "declined".
export function watchMyRequest(uid, onStatus, onError) {
  return onSnapshot(doc(db, "requests", uid), { includeMetadataChanges: true }, (snap) => {
    if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) return; // trust only the server
    onStatus(snap.exists() ? snap.data().status : null);
  }, onError);
}

export function requestAccess(user) {
  return setDoc(doc(db, "requests", user.uid), {
    email: user.email,
    name: (user.displayName || "").slice(0, 100),
    status: "pending",
    createdAt: serverTimestamp()
  });
}

// All requests. Only the owner may read them; for everyone else the rules refuse.
export function watchAllRequests(onList, onRefused) {
  return onSnapshot(collection(db, "requests"), { includeMetadataChanges: true }, (snap) => {
    if (snap.metadata.fromCache) return;
    onList(snap.docs.map((d) => {
      const r = d.data({ serverTimestamps: "estimate" });
      return { uid: d.id, email: r.email, name: r.name, status: r.status, createdAt: r.createdAt.toMillis() };
    }).sort((a, b) => b.createdAt - a.createdAt));
  }, onRefused);
}

export function setRequestStatus(uid, status) {
  const batch = writeBatch(db);
  batch.update(doc(db, "requests", uid), { status });
  // Without access a person also disappears from the leaderboard.
  if (status === "declined") batch.delete(doc(db, "cards", uid));
  return batch.commit();
}

// ---- community ----

export function watchCards(onCards, onError) {
  return onSnapshot(collection(db, "cards"), (snap) => {
    const cards = {};
    snap.forEach((d) => { cards[d.id] = d.data(); });
    onCards(cards);
  }, onError);
}

export function publishCard(uid, card) {
  return setDoc(doc(db, "cards", uid), card, { merge: true });
}

export function removeCard(uid) {
  return deleteDoc(doc(db, "cards", uid));
}

const pairOf = (a, b) => [a, b].sort();
const friendRef = (a, b) => doc(db, "friends", pairOf(a, b).join("_"));

// Reports { otherUid: "friend" | "incoming" | "sent" }.
export function watchFriends(uid, onFriends, onError) {
  return onSnapshot(query(collection(db, "friends"), where("users", "array-contains", uid)), (snap) => {
    const friends = {};
    snap.forEach((d) => {
      const f = d.data();
      const other = f.users[0] === uid ? f.users[1] : f.users[0];
      friends[other] = f.status === "accepted" ? "friend" : f.from === uid ? "sent" : "incoming";
    });
    onFriends(friends);
  }, onError);
}

export function askFriend(uid, other) {
  return setDoc(friendRef(uid, other), {
    users: pairOf(uid, other), from: uid, status: "pending", createdAt: serverTimestamp()
  });
}

export function acceptFriend(uid, other) {
  return updateDoc(friendRef(uid, other), { status: "accepted" });
}

// Declines or cancels a request, or ends a friendship.
export function removeFriend(uid, other) {
  return deleteDoc(friendRef(uid, other));
}

// Opens the user's data. `normalize` returns data in a fixed shape and key order.
//   onData(data)          first load and every later change (from any device)
//   onNew()               the account has no data yet; returns the data to start with
//   onStatus(state)       "saving" | "saved" | "syncing" | "offline"
//   onError(error)
export function openStore(uid, { normalize, onData, onNew, onStatus, onError }) {
  const userRef = doc(db, "users", uid);
  const monthsRef = collection(db, "users", uid, "months");

  let profile = null;       // last known users/{uid} content
  let months = null;        // last known { "YYYY-MM": { id: session } }
  let userMeta = null, monthsMeta = null;
  let seeded = false;

  const monthOf = (session) => session.date.slice(0, 7);

  function current() {
    const sessions = [];
    Object.values(months).forEach((m) => sessions.push(...Object.values(m)));
    return normalize({ subjects: profile.subjects, settings: profile.settings, sessions });
  }

  function emit() {
    if (userMeta && monthsMeta) {
      const pending = userMeta.hasPendingWrites || monthsMeta.hasPendingWrites;
      const stale = userMeta.fromCache || monthsMeta.fromCache;
      onStatus(!navigator.onLine ? "offline" : pending ? "saving" : stale ? "syncing" : "saved");
    }
    if (profile && months) onData(current());
  }

  onSnapshot(userRef, { includeMetadataChanges: true }, (snap) => {
    userMeta = snap.metadata;
    if (snap.exists()) {
      profile = snap.data();
    } else if (!snap.metadata.fromCache && !seeded) {
      // Only the server can tell us that the account is really new.
      seeded = true;
      const initial = normalize(onNew());
      profile = { subjects: [], settings: {} };
      months = months || {};
      save(initial, true);
      return;
    }
    emit();
  }, onError);

  onSnapshot(monthsRef, { includeMetadataChanges: true }, (snap) => {
    monthsMeta = snap.metadata;
    const next = {};
    snap.forEach((d) => { next[d.id] = d.data().sessions || {}; });
    months = next;
    emit();
  }, onError);

  window.addEventListener("online", emit);
  window.addEventListener("offline", emit);

  // Writes only what differs from the last known cloud state.
  function save(data, writeProfile) {
    const next = normalize(data);
    const before = current();
    const batch = writeBatch(db);
    let changed = false;

    const profilePatch = {};
    if (writeProfile || JSON.stringify(next.subjects) !== JSON.stringify(before.subjects)) {
      profilePatch.subjects = next.subjects;
    }
    if (writeProfile || JSON.stringify(next.settings) !== JSON.stringify(before.settings)) {
      profilePatch.settings = next.settings;
    }
    if (Object.keys(profilePatch).length) {
      batch.set(userRef, profilePatch, { merge: true });
      changed = true;
    }

    const known = new Map();
    before.sessions.forEach((s) => known.set(monthOf(s) + "/" + s.id, JSON.stringify(s)));
    const patches = {};
    const patch = (month, id, value) => { (patches[month] = patches[month] || {})[id] = value; };
    next.sessions.forEach((s) => {
      const key = monthOf(s) + "/" + s.id;
      if (known.get(key) !== JSON.stringify(s)) patch(monthOf(s), s.id, s);
      known.delete(key);
    });
    known.forEach((_, key) => patch(key.slice(0, 7), key.slice(8), deleteField()));
    Object.keys(patches).forEach((month) => {
      batch.set(doc(monthsRef, month), { sessions: patches[month] }, { merge: true });
      changed = true;
    });

    if (changed) batch.commit().catch(onError);
  }

  return { save: (data) => save(data, false) };
}
