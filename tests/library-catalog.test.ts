// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import type { LibraryState } from "../src/shared/messages";

const { sendMessage } = vi.hoisted(() => ({ sendMessage: vi.fn() }));
vi.mock("wxt/browser", () => ({
  browser: {
    runtime: { sendMessage },
    storage: { onChanged: { addListener: vi.fn() } },
  },
}));

it("remplace une fiche MAL incorrecte depuis un anime terminé", async () => {
  const state: LibraryState = {
    animes: [{
      id: "anime", title: "Jack-of-All-Trades", status: "completed", seasonNumber: 1,
      watchedCount: 12, total: 10, lastActivity: 1, resume: null,
      seasons: [{ id: "season", provisional: true, episodes: [], watchedCount: 12, total: 10 }],
      catalog: { status: "confirmed", malId: 10, candidates: [] },
    }],
    totals: { animes: 1, watchedEpisodes: 12, lastActivity: 1 },
    resumeUrls: {},
  };
  sendMessage.mockImplementation(async (request) => {
    if (request.type === "mal.search") {
      return { ok: true, value: [{ id: 12, title: "Bonne fiche", num_episodes: 12 }] };
    }
    if (request.type === "mal.choose") {
      state.animes[0]!.catalog.malId = request.malId;
      state.animes[0]!.total = 12;
      return { ok: true, value: true };
    }
    return state;
  });
  document.body.innerHTML = '<main id="app"></main>';
  const findButton = (label: string, required = true) => {
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(label));
    if (required) expect(button).toBeDefined();
    return button!;
  };
  await import("../src/entrypoints/library/main");
  await vi.waitFor(() => findButton("Terminés"));
  findButton("Terminés").click();
  document.querySelector<HTMLElement>(".card")!.click();
  expect(findButton("Retirer de la bibliothèque", false)).toBeUndefined();
  document.querySelector<HTMLButtonElement>(".anime-settings")!.click();
  findButton("Modifier la fiche MAL").click();
  expect(document.querySelector(".anime-menu")).toBeNull();
  const search = document.querySelector<HTMLFormElement>(".mal-search")!;
  search.querySelector("input")!.value = "Bonne fiche";
  search.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(document.querySelector(".option")).not.toBeNull());
  expect(findButton("Confirmer").disabled).toBe(true);
  document.querySelector<HTMLInputElement>('.option input[value="12"]')!.click();
  findButton("Confirmer").click();
  await vi.waitFor(() => expect(document.querySelector(".panel-foot")?.textContent).toContain("12 épisodes vus sur 12"));
  expect(sendMessage).toHaveBeenCalledWith({ type: "mal.choose", seasonId: "season", malId: 12 });
});

it("retire un anime déjà vu depuis la roue crantée, après confirmation", async () => {
  vi.resetModules();
  sendMessage.mockReset();
  const state: LibraryState = {
    animes: [{
      id: "anime", title: "Mauvais anime", status: "in-progress", seasonNumber: 1,
      watchedCount: 3, total: 12, lastActivity: 1, resume: null,
      seasons: [{ id: "season", provisional: false, episodes: [], watchedCount: 3, total: 12 }],
      catalog: { status: "confirmed", malId: 10, candidates: [] },
    }],
    totals: { animes: 1, watchedEpisodes: 3, lastActivity: 1 },
    resumeUrls: {},
  };
  sendMessage.mockImplementation(async (request) => {
    if (request.type === "library.hide") {
      state.animes = [];
      return { ok: true };
    }
    return state;
  });
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal("confirm", confirm);
  try {
    document.body.innerHTML = '<main id="app"></main>';
    await import("../src/entrypoints/library/main");
    await vi.waitFor(() => expect(document.querySelector(".card")).not.toBeNull());
    document.querySelector<HTMLElement>(".card")!.click();
    const remove = () => {
      document.querySelector<HTMLButtonElement>(".anime-settings")!.click();
      [...document.querySelectorAll<HTMLButtonElement>(".anime-menu button")]
        .find((b) => b.textContent?.startsWith("Retirer"))!.click();
    };

    remove();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("3 épisodes vus restent enregistrés"));
    expect(sendMessage).not.toHaveBeenCalledWith({ type: "library.hide", animeId: "anime" });
    remove();
    expect(sendMessage).toHaveBeenCalledWith({ type: "library.hide", animeId: "anime" });
    await vi.waitFor(() => expect(document.querySelector(".panel")).toBeNull());
  } finally {
    vi.unstubAllGlobals();
  }
});
