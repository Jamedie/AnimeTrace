// Service worker : point d'entrée du cœur (ARCHITECTURE.md §2).
// Seul endroit qui écrit l'historique ; les scripts lui envoient des messages.

import { browser } from "wxt/browser";
import type { EpisodeObservation } from "../connectors/types";
import type { ProgressReport } from "../core/history/playback";
import {
  listDomains,
  openDatabase,
  readLibrary,
  recordDomainActivated,
  type Database,
} from "../adapters/storage/database";
import {
  recordOpened,
  recordProgress,
} from "../adapters/storage/history-store";
import { syncContentScripts } from "../adapters/browser/content-scripts";
import {
  bindPlaybackTab,
  clearPlaybackTab,
  matchesDocument,
  playbackDocument,
  readPlaybackTab,
  savePlaybackPlayers,
} from "../adapters/browser/playback-document";
import {
  currentEpisodeView,
  indexHistory,
  recentAnimes,
} from "../core/history/views";
import {
  originPattern,
  playerHosts,
  redirectedPlayerHosts,
} from "../core/domains/origins";
import { createOperation } from "../core/sync/operations";
import { findConnector } from "../connectors";
import type {
  BackupRequest,
  CloudRequest,
  CoverInfo,
  LibraryState,
  MalRequest,
  PageRequest,
  PopupState,
} from "../shared/messages";
import * as malSync from "../adapters/mal/sync";
import { hasMalAccess } from "../adapters/mal/client";
import {
  answerMal,
  saveLink,
} from "../adapters/storage/catalog-store";
import * as cloudSync from "../adapters/supabase/sync";
import { importLocalLibraryChoices, saveLibraryChoices } from "../adapters/storage/sync-store";
import { readLibraryView } from "../adapters/storage/library-query";
import { buildBackupFile, parseBackupFile } from "../core/backup/backup-file";
import {
  importBackup,
  readBackupData,
} from "../adapters/storage/backup-store";

type Message =
  | { type: "episode"; observation: EpisodeObservation }
  | { type: "page.clear" }
  | { type: "progress"; report: ProgressReport }
  | { type: "players"; srcs: string[] }
  | { type: "probe.result" }
  | PageRequest
  | CloudRequest
  | MalRequest
  | BackupRequest;

async function isGranted(host: string): Promise<boolean> {
  return browser.permissions.contains({ origins: [originPattern(host)] });
}

/**
 * Domaines réellement chargés dans les cadres de l'onglet. Révèle les lecteurs qui redirigent
 * (VOE : voe.sx → adresse changeante). Nécessite l'autorisation facultative « webNavigation ».
 */
async function frameHosts(
  tabId: number,
  playerSrcs: string[],
  pageHost: string,
): Promise<string[]> {
  if (!(await browser.permissions.contains({ permissions: ["webNavigation"] })))
    return [];
  const frames = (await browser.webNavigation.getAllFrames({ tabId })) ?? [];
  return redirectedPlayerHosts(
    frames.map((f) => f.url),
    playerSrcs,
    pageHost,
  );
}

async function notGranted(hosts: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const host of hosts) if (!(await isGranted(host))) out.push(host);
  return out;
}

/** État de la fenêtre de l'icône pour l'onglet actif. */
export async function popupState(
  db: Database,
  tabId: number | null,
): Promise<PopupState> {
  const lib = await readLibrary(db);
  const { binding, playerSrcs } =
    tabId === null
      ? { binding: undefined, playerSrcs: [] }
      : await readPlaybackTab(tabId);
  const pageHost = binding?.url ? new URL(binding.url).hostname : "";
  const pagePlayers = [
    ...playerHosts(playerSrcs, pageHost),
    ...(binding && tabId !== null
      ? await frameHosts(tabId, playerSrcs, pageHost)
      : []),
  ];
  const blockedPlayers = binding
    ? await notGranted([...new Set(pagePlayers)])
    : [];
  // Si un lecteur bloque, on propose aussi les autres lecteurs connus du site : une seule confirmation.
  const known = binding
    ? (findConnector(binding.site)?.playerDomains ?? [])
    : [];
  const suggestedPlayers = blockedPlayers.length
    ? await notGranted(known.filter((h) => !blockedPlayers.includes(h)))
    : [];
  const history = indexHistory(lib);
  const cards = new Map(
    (await readLibraryView(db, lib, history)).animes.map(
      (a) => [a.id, a],
    ),
  );
  const cover = (animeId: string): CoverInfo => {
    const a = cards.get(animeId);
    return {
      total: a?.total ?? null,
      ...(a?.catalog.picture && { picture: a.catalog.picture }),
      ...(a && { seasonNumber: a.seasonNumber }),
    };
  };
  const current = binding ? currentEpisodeView(lib, binding.versionId, history) : null;
  return {
    catalogEnabled: await hasMalAccess(),
    current: current ? { ...current, ...cover(current.animeId) } : null,
    recent: recentAnimes(lib, lib.animes.length, history).flatMap((r) => {
      const anime = cards.get(r.animeId);
      if (!anime) return [];
      const resume = anime.resume;
      return [{
        ...r,
        ...cover(r.animeId),
        watchedCount: anime.watchedCount,
        nextNumber: resume?.number ?? r.lastNumber,
        nextUrl: resume?.knownUrl ?? null,
      }];
    }).slice(0, 3),
    blockedPlayers,
    suggestedPlayers,
    framesVisible: await browser.permissions.contains({
      permissions: ["webNavigation"],
    }),
  };
}

/** Bibliothèque complète, avec l'adresse de reprise de chaque anime. */
async function libraryState(db: Database): Promise<LibraryState> {
  const view = await readLibraryView(db);
  const resumeUrls: Record<string, string | null> = {};
  const library = await readLibrary(db);
  for (const a of view.animes) {
    resumeUrls[a.id] = a.resume?.knownUrl ?? null;
    if (resumeUrls[a.id] || !a.resume) continue;
    const season = a.seasons[0];
    for (const episode of season?.episodes ?? []) {
      const versionIds = new Set(library.versions
        .filter((v) => library.episodes.some((e) => e.id === v.episodeId && e.seasonId === season!.id && e.number === episode.number))
        .map((v) => v.id));
      const source = library.sourceRefs.find((r) => r.entity === "version" && versionIds.has(r.entityId) && r.url);
      if (!source?.url) continue;
      const fallback = findConnector(source.site)?.animeUrl?.(source.url);
      if (fallback) {
        resumeUrls[a.id] = fallback;
        break;
      }
    }
  }
  return { ...view, resumeUrls };
}


/** Identifiant stable de cet ordinateur, pour le journal de synchronisation. */
async function getDeviceId(): Promise<string> {
  const { deviceId } = await browser.storage.local.get("deviceId");
  if (typeof deviceId === "string") return deviceId;
  const id = crypto.randomUUID();
  await browser.storage.local.set({ deviceId: id });
  return id;
}

async function start() {
  const db = await openDatabase();
  await syncContentScripts();
  const deviceId = await getDeviceId();
  await importLocalLibraryChoices(db, await browser.storage.local.get(null), deviceId);
  return { db, deviceId };
}

let scheduleSync: () => void = () => {};

export default defineBackground(() => {
  const ready = start();
  ready.catch((error) =>
    console.error("AnimeTrace : démarrage impossible", error),
  );
  // Les messages sont traités un par un, dans l'ordre d'arrivée.
  let queue: Promise<unknown> = Promise.resolve();

  browser.runtime.onMessage.addListener(
    (message: Message, sender, sendResponse) => {
      // Demandes des pages de l'extension (fenêtre de l'icône, bibliothèque…).
      // sendResponse + « return true » : compatible avec toutes les versions de Chromium.
      if (message.type.startsWith("mal.")) {
        const m = message as MalRequest;
        void ready
          .then(async ({ db, deviceId }): Promise<unknown> => {
            if (m.type === "mal.status") return malSync.status(db);
            if (m.type === "mal.connect") {
              const s = await malSync.connect(db);
              void malSync.runMal(db, deviceId);
              return s;
            }
            if (m.type === "mal.disconnect") return malSync.disconnect(db);
            if (m.type === "mal.search") return malSync.search(db, m.query);
            if (m.type === "mal.choose") {
              await saveLink(
                db,
                m.malId === null
                  ? {
                      seasonId: m.seasonId,
                      status: "rejected",
                      method: "user",
                      at: Date.now(),
                    }
                  : {
                      seasonId: m.seasonId,
                      status: "confirmed",
                      malId: m.malId,
                      method: "user",
                      at: Date.now(),
                    },
                deviceId,
              );
              void malSync.runMal(db, deviceId, { rerunIfRunning: true });
              void browser.storage.local.set({ libraryUpdated: crypto.randomUUID() }).catch(() => {});
              return true;
            }
            if (m.type === "mal.answer") {
              await answerMal(db, m.malId, m.answer, deviceId);
              void malSync.runMal(db, deviceId, { rerunIfRunning: true });
              return true;
            }
            await malSync.runMal(db, deviceId);
            return malSync.status(db);
          })
          .then(
            (value) => sendResponse({ ok: true, value }),
            (error) =>
              sendResponse({
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              }),
          );
        return true;
      }
      if (message.type.startsWith("cloud.")) {
        // Le cloud ne passe pas par la file : une synchronisation ne bloque pas l'enregistrement des lectures.
        const m = message as CloudRequest;
        void ready
          .then(async ({ db }): Promise<unknown> => {
            if (m.type === "cloud.status") return cloudSync.status(db);
            if (m.type === "cloud.configure") {
              await cloudSync.configure({ url: m.url, key: m.key });
              return cloudSync.status(db);
            }
            if (m.type === "cloud.signIn")
              return cloudSync.signIn(db, m.email, m.password);
            if (m.type === "cloud.signOut") return cloudSync.signOut(db);
            return cloudSync.syncNow(db);
          })
          .then(
            (value) => sendResponse({ ok: true, value }),
            (error) =>
              sendResponse({
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              }),
          );
        return true;
      }
      if (message.type.startsWith("backup.")) {
        const m = message as BackupRequest;
        // Dans la file : l'import ne croise pas l'enregistrement d'une lecture.
        const task = queue.then(async (): Promise<unknown> => {
          const { db, deviceId } = await ready;
          if (m.type === "backup.export") {
            const d = await readBackupData(db);
            return buildBackupFile(d.library, d.links, Date.now());
          }
          const report = await importBackup(
            db,
            await parseBackupFile(m.content),
            deviceId,
            Date.now(),
          );
          scheduleSync();
          return report;
        });
        queue = task.catch(() => {});
        task.then(
          (value) => sendResponse({ ok: true, value }),
          (error) =>
            sendResponse({
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            }),
        );
        return true;
      }
      if (
        message.type === "popup.state" ||
        message.type === "library.state" ||
        message.type === "library.hide" ||
        message.type === "library.previous" ||
        message.type === "domains.list" ||
        message.type === "domains.activated"
      ) {
        const task = queue.then(async () => {
          const { db, deviceId } = await ready;
          if (message.type === "popup.state")
            return popupState(db, message.tabId);
          if (message.type === "library.state") return libraryState(db);
          if (message.type === "library.hide") {
            const anime = (await libraryState(db)).animes.find((a) => a.id === message.animeId);
            if (!anime) return { ok: false, error: "Cet anime n’est plus dans la bibliothèque." };
            await saveLibraryChoices(db, [{
              type: "library.hidden", payload: { animeId: anime.id, through: anime.lastActivity },
            }], deviceId);
            scheduleSync();
            void browser.storage.local.set({ libraryUpdated: crypto.randomUUID() }).catch(() => {});
            return { ok: true };
          }
          if (message.type === "library.previous") {
            const season = (await libraryState(db)).animes
              .flatMap((a) => a.seasons).find((s) => s.id === message.seasonId);
            if (season?.previousQuestion?.to !== message.through)
              return { ok: false, error: "La progression a changé. Recharge la bibliothèque." };
            await saveLibraryChoices(db, [{
              type: "library.previous",
              payload: {
                seasonId: season.id,
                reviewed: message.through,
                confirmed: message.watched ? message.through : 0,
              },
            }], deviceId);
            scheduleSync();
            void browser.storage.local.set({ libraryUpdated: crypto.randomUUID() }).catch(() => {});
            return { ok: true };
          }
          if (message.type === "domains.list") return listDomains(db);
          for (const d of message.hosts) {
            const domain = { ...d, activatedAt: Date.now() };
            await recordDomainActivated(
              db,
              domain,
              createOperation(
                { type: "domain.activated", payload: domain },
                deviceId,
                domain.activatedAt,
              ),
            );
          }
          await syncContentScripts();
          return { ok: true };
        });
        queue = task.catch(() => {});
        task.then(sendResponse, (error) => {
          console.error("AnimeTrace : demande non traitée", error);
          sendResponse(null);
        });
        return true;
      }
      if (message.type === "probe.result") return; // destiné à la fenêtre de l'icône

      const tabId = sender.tab?.id;
      const frameId = sender.frameId;
      if (tabId === undefined || frameId === undefined || !sender.documentId) return;
      queue = queue
        .then(async () => {
          const { db, deviceId } = await ready;
          const active = await playbackDocument(tabId);
          if (!active) return;
          if (message.type === "episode" && frameId === 0) {
            if (!matchesDocument(active, sender)) return;
            const version = await recordOpened(
              db,
              message.observation,
              deviceId,
              Date.now(),
            );
            // Associe l'onglet à cette version pour les rapports du lecteur.
            await bindPlaybackTab(tabId, {
              ...active,
              versionId: version.id,
              site: message.observation.site,
            });
          } else if (message.type === "page.clear" && frameId === 0) {
            if (!matchesDocument(active, sender)) return;
            await clearPlaybackTab(tabId);
            return;
          } else if (message.type === "players" && frameId === 0) {
            if (!matchesDocument(active, sender)) return;
            await savePlaybackPlayers(tabId, {
              ...active,
              srcs: message.srcs,
            });
            return;
          } else if (message.type === "progress") {
            const { binding } = await readPlaybackTab(tabId, active);
            if (!binding) return;
            const player =
              frameId === 0 ? active : await playbackDocument(tabId, frameId);
            if (!matchesDocument(player, sender)) return;
            await recordProgress(
              db,
              binding.versionId,
              message.report,
              deviceId,
              Date.now(),
            );
          }
          scheduleSync();
        })
        .catch((error) =>
          console.error("AnimeTrace : message non traité", error),
        );
    },
  );

  // Synchronisation : chaque minute, et quelques secondes après une lecture enregistrée.
  void browser.alarms.create("cloud-sync", { periodInMinutes: 1 });
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === "cloud-sync")
      void ready.then(async ({ db, deviceId }) => {
        await cloudSync.syncNow(db);
        await malSync.runMal(db, deviceId);
      });
  });
  let syncTimer: ReturnType<typeof setTimeout> | undefined;
  scheduleSync = () => {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(
      () => void ready.then(({ db }) => cloudSync.syncNow(db)),
      5000,
    );
  };

  browser.tabs.onRemoved.addListener(
    (id) => void clearPlaybackTab(id),
  );
  // Nouveau domaine accordé ou retiré : les scripts suivent.
  browser.permissions.onAdded.addListener(() => void syncContentScripts());
  browser.permissions.onRemoved.addListener(() => void syncContentScripts());
});
