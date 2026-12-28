/* Публичный сайт розыгрыша (GitHub Pages).
 *
 * Безопасность: Telegram ID никогда не считается доверенным с клиента.
 * Данные Telegram Login Widget подписаны Telegram, а сервер проверяет
 * подпись и срок актуальности (см. backend/app/auth/telegram_auth.py).
 *
 * Офлайн-режим: если сервер недоступен, заявка сохраняется в localStorage
 * и отправляется автоматически после восстановления связи. Такая заявка
 * НЕ считается подтверждённой регистрацией.
 */

(function () {
  "use strict";

  // ============================================================
  // НАСТРОЙКИ САЙТА — замените на свои значения перед публикацией.
  // ============================================================
  // Адрес сервера Trackify (HTTPS), без завершающего слэша.
  const API_BASE = "https://prost-server.tail511296.ts.net";
  // Username бота (резервное значение, если сервер недоступен и нет кэша).
  const BOT_USERNAME_FALLBACK = "";
  // ============================================================

  const FETCH_TIMEOUT_MS = 8000;
  const RETRY_INTERVAL_MS = 30000;
  const PAGE_SIZE = 50;

  // Даты розыгрыша (UTC+6): старт 28.12.2026 23:00, финиш 29.12.2026 22:00.
  const GIVEAWAY_START = new Date("2026-12-28T23:00:00+06:00").getTime();
  const GIVEAWAY_END = new Date("2026-12-29T22:00:00+06:00").getTime();

  const LS = {
    CONFIG: "trackify.config",
    PARTICIPANTS: "trackify.participants",
    LOGIN: "trackify.login",
    PENDING: "trackify.pending",
    LASTRESULT: "trackify.lastresult",
  };

  const $ = (id) => document.getElementById(id);

  let listOffset = 0;
  let listTotal = 0;
  let widgetRenderedFor = null;

  // ---------- Утилиты ----------
  function escapeHtml(value) {
    if (value === null || value === undefined) return "";
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function lsGet(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function lsSet(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      /* приватный режим — не критично */
    }
  }

  function lsRemove(key) {
    try {
      localStorage.removeItem(key);
    } catch (e) {
      /* ignore */
    }
  }

  function formatDateTime(iso) {
    if (!iso) return "—";
    try {
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return String(iso);
      return date.toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch (e) {
      return String(iso);
    }
  }

  async function fetchJson(path, options) {
    options = options || {};
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(API_BASE + path, {
        method: options.method || "GET",
        headers: options.body
          ? { "Content-Type": "application/json" }
          : undefined,
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
      let data = null;
      try {
        data = await response.json();
      } catch (e) {
        data = null;
      }
      return { response, data };
    } finally {
      clearTimeout(timer);
    }
  }

  function setOfflineBanner(visible) {
    $("offlineBanner").hidden = !visible;
  }

  // ---------- Таймер розыгрыша ----------
  function updateTimer() {
    const now = Date.now();
    let remaining = 0;
    let status = "";
    let heading = "ДО ОКОНЧАНИЯ РОЗЫГРЫША";
    if (now < GIVEAWAY_START) {
      remaining = GIVEAWAY_START - now;
      status = "СКОРО СТАРТ";
      heading = "ДО НАЧАЛА РОЗЫГРЫША";
    } else if (now < GIVEAWAY_END) {
      remaining = GIVEAWAY_END - now;
      status = "РОЗЫГРЫШ ИДЁТ";
    } else {
      status = "ЗАВЕРШЁН";
      heading = "РОЗЫГРЫШ ЗАВЕРШЁН";
    }
    const total = Math.max(0, Math.floor(remaining / 1000));
    $("days").textContent = String(Math.floor(total / 86400)).padStart(2, "0");
    $("hours").textContent = String(
      Math.floor((total % 86400) / 3600),
    ).padStart(2, "0");
    $("minutes").textContent = String(Math.floor((total % 3600) / 60)).padStart(
      2,
      "0",
    );
    $("seconds").textContent = String(total % 60).padStart(2, "0");
    $("timerStatus").textContent = status;
    $("timerHeading").textContent = heading;
    const timerStatus = $("timerStatus");
    if (status === "РОЗЫГРЫШ ИДЁТ") timerStatus.classList.add("live");
    else timerStatus.classList.remove("live");
  }

  // ---------- Анимации появления ----------
  function initReveal() {
    const nodes = document.querySelectorAll(".reveal");
    if (!("IntersectionObserver" in window)) {
      nodes.forEach((n) => n.classList.add("visible"));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12 },
    );
    nodes.forEach((n) => observer.observe(n));
  }

  // ---------- Конфигурация ----------
  async function loadConfig() {
    try {
      const { response, data } = await fetchJson("/api/public/config");
      if (response.ok && data) {
        lsSet(LS.CONFIG, data);
        setOfflineBanner(false);
        renderConfig(data);
        return data;
      }
      throw new Error("config error");
    } catch (e) {
      const cached = lsGet(LS.CONFIG, null);
      setOfflineBanner(true);
      if (cached) {
        renderConfig(cached, true);
      } else {
        renderConfig(null);
      }
      return cached;
    }
  }

  function renderConfig(config, stale) {
    if (!config) {
      $("giveawayTitle").innerHTML =
        'ТВОЙ ШАНС<br><span class="accent">ВЫИГРАТЬ.</span>';
      $("conditionsText").textContent =
        "Сервер недоступен. Как только связь восстановится, здесь появятся условия розыгрыша.";
      $("loginHint").textContent =
        "Вход через Telegram станет доступен при связи с сервером.";
      $("statsCount").textContent = "—";
      $("statsActive").textContent = "—";
      return;
    }
    // Заголовок сайта берём из конфига сервера, если он задан.
    if (config.giveaway_title) {
      $("giveawayTitle").textContent = config.giveaway_title;
    }
    $("conditionsText").textContent =
      config.giveaway_conditions || "Условия участия не заданы.";
    const channelBtn = $("channelBtn");
    const groupBtn = $("groupBtn");
    if (config.channel_url) {
      channelBtn.href = config.channel_url;
      channelBtn.style.display = "";
    } else {
      channelBtn.style.display = "none";
    }
    if (config.group_url) {
      groupBtn.href = config.group_url;
      groupBtn.style.display = "";
    } else {
      groupBtn.style.display = "none";
    }
    $("statsCount").textContent = String(config.participants_total || 0);
    $("statsActive").textContent = String(config.participants_active || 0);
    if (stale) {
      $("listNote").textContent =
        "Показаны данные из кэша (сервер временно недоступен). Количество участников может отличаться от актуального.";
    } else {
      $("listNote").textContent =
        "Список обновляется после подтверждённых проверок.";
    }
    renderLoginWidget(config.bot_username || BOT_USERNAME_FALLBACK);
  }

  // ---------- Telegram Login Widget ----------
  function renderLoginWidget(botUsername) {
    const area = $("loginArea");
    if (!botUsername) {
      area.innerHTML =
        '<p class="muted" id="loginHint">Вход через Telegram недоступен: не удалось получить имя бота. Попробуйте позже.</p>';
      widgetRenderedFor = null;
      return;
    }
    if (widgetRenderedFor === botUsername && area.querySelector("script"))
      return;
    widgetRenderedFor = botUsername;

    area.innerHTML =
      '<p class="muted" id="loginHint">Войдите через Telegram, чтобы проверить участие:</p>';

    const script = document.createElement("script");
    script.async = true;
    script.src = "https://telegram.org/js/telegram-widget.js?22";
    script.setAttribute("data-telegram-login", botUsername);
    script.setAttribute("data-size", "large");
    script.setAttribute("data-userpic", "false");
    script.setAttribute("data-request-access", "write");
    script.setAttribute("data-onauth", "window.__trackifyOnTelegramAuth");
    area.appendChild(script);
  }

  // ---------- Проверка участия ----------
  window.__trackifyOnTelegramAuth = function (user) {
    if (!user || !user.id || !user.hash) return;
    lsSet(LS.LOGIN, user);
    showCheckActions(true);
    submitCheck(user);
  };

  function showCheckActions(visible) {
    $("checkActions").hidden = !visible;
  }

  async function submitCheck(user) {
    const resultBox = $("resultBox");
    resultBox.hidden = false;
    resultBox.className = "result";
    $("resultStatus").textContent = "Проверяем участие...";
    $("resultMessage").textContent = "";
    $("resultTime").textContent = "";
    $("btnCheck").disabled = true;

    try {
      const { response, data } = await fetchJson(
        "/api/public/check-participation",
        {
          method: "POST",
          body: user,
        },
      );

      if (response.ok && data) {
        setOfflineBanner(false);
        lsRemove(LS.PENDING);
        $("pendingBanner").hidden = true;
        lsSet(LS.LASTRESULT, data);
        renderResult(data);
        refreshCountsAndList();
        return;
      }

      if (response.status === 401) {
        // Подпись не прошла или данные устарели — нужна повторная авторизация.
        lsRemove(LS.LOGIN);
        lsRemove(LS.PENDING);
        $("pendingBanner").hidden = true;
        showCheckActions(false);
        renderResult({
          status: "pending",
          status_label: "Требуется повторный вход",
          message:
            (data && data.detail && data.detail.message) ||
            "Сессия Telegram истекла. Войдите через Telegram заново.",
        });
        return;
      }

      // Иная ошибка сервера — показываем сообщение, заявку сохраняем.
      const message =
        (data && data.detail && data.detail.message) ||
        "Сервер вернул ошибку. Заявка сохранена, повторим отправку.";
      savePending(user, message);
      return;
    } catch (e) {
      // Сеть/таймаут — сохраняем заявку для автоматической отправки.
      savePending(user, "Сервер временно недоступен.");
      return;
    } finally {
      $("btnCheck").disabled = false;
    }
  }

  function savePending(user, message) {
    lsSet(LS.PENDING, {
      user: user,
      savedAt: new Date().toISOString(),
      message: message,
    });
    $("pendingBanner").hidden = false;
    setOfflineBanner(true);
    renderResult({
      status: "pending",
      status_label: "Заявка сохранена",
      message:
        message +
        " Регистрация подтвердится автоматически после восстановления связи с сервером.",
    });
  }

  function renderResult(data) {
    const resultBox = $("resultBox");
    resultBox.hidden = false;
    $("resultPlaceholder").hidden = true;
    const status = data.status || "pending";
    const kindMap = {
      active: "ok",
      not_subscribed_channel: "warn",
      not_in_group: "warn",
      needs_recheck: "warn",
      pending: "warn",
    };
    resultBox.className = "result " + (kindMap[status] || "");
    $("resultStatus").textContent = data.status_label || status;
    $("resultMessage").textContent = data.message || "";
    $("resultTime").textContent = data.registered_at
      ? "Зарегистрирован: " + formatDateTime(data.registered_at)
      : "";
  }

  function restoreLastResult() {
    const last = lsGet(LS.LASTRESULT, null);
    if (last) renderResult(last);
  }

  // ---------- Публичный список и счётчики ----------
  async function loadParticipants(offset, fromCache) {
    try {
      const { response, data } = await fetchJson(
        `/api/public/participants?limit=${PAGE_SIZE}&offset=${offset}`,
      );
      if (response.ok && data) {
        setOfflineBanner(false);
        if (offset === 0) lsSet(LS.PARTICIPANTS, data);
        renderParticipants(data, false, offset);
        return;
      }
      throw new Error("participants error");
    } catch (e) {
      const cached = lsGet(LS.PARTICIPANTS, null);
      setOfflineBanner(true);
      if (cached && offset === 0) {
        renderParticipants(cached, true, 0);
      } else if (offset === 0) {
        renderParticipants({ items: [], total: 0 }, true, 0);
      }
    }
  }

  function renderParticipants(data, stale, offset) {
    const list = $("participantsList");
    const items = (data && data.items) || [];
    listTotal = (data && data.total) || 0;
    if (!items.length) {
      list.innerHTML =
        '<div class="empty">' +
        (stale
          ? "Список недоступен: сервер временно не отвечает."
          : "Пока никто не зарегистрирован. Станьте первым!") +
        "</div>";
      $("btnMore").hidden = true;
      return;
    }
    list.innerHTML = items
      .map(
        (p) => `
      <div class="participant">
        <div class="participant-main">
          <div class="participant-name">${escapeHtml(p.display_name || "Участник")}</div>
          <div class="participant-date">регистрация: ${escapeHtml(formatDateTime(p.registered_at))}</div>
        </div>
        <span class="badge ${badgeClass(p.status)}">${escapeHtml(p.status_label || p.status || "")}</span>
      </div>`,
      )
      .join("");
    listOffset = offset + items.length;
    $("btnMore").hidden = listOffset >= listTotal;
    if (stale) {
      $("listNote").textContent =
        "Показан кэшированный список (сервер недоступен). Актуальный статус может отличаться.";
    }
  }

  function badgeClass(status) {
    return (
      {
        active: "ok",
        not_subscribed_channel: "warn",
        not_in_group: "warn",
        needs_recheck: "warn",
        pending: "",
      }[status] || ""
    );
  }

  async function refreshCountsAndList() {
    try {
      const { response, data } = await fetchJson("/api/public/config");
      if (response.ok && data) {
        $("statsCount").textContent = String(data.participants_total || 0);
        $("statsActive").textContent = String(data.participants_active || 0);
        lsSet(LS.CONFIG, data);
      }
    } catch (e) {
      /* счётчики не критичны */
    }
    loadParticipants(0);
  }

  // ---------- Офлайн-повторы ----------
  function retryPending() {
    const pending = lsGet(LS.PENDING, null);
    if (!pending || !pending.user) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    $("pendingBanner").hidden = false;
    submitCheck(pending.user);
  }

  function bindEvents() {
    updateTimer();
    setInterval(updateTimer, 1000);
    initReveal();

    $("btnCheck").addEventListener("click", () => {
      const login = lsGet(LS.LOGIN, null);
      if (!login) {
        renderResult({
          status: "pending",
          status_label: "Требуется вход",
          message: "Сначала войдите через Telegram (кнопка выше).",
        });
        return;
      }
      submitCheck(login);
    });

    $("btnResetLogin").addEventListener("click", () => {
      lsRemove(LS.LOGIN);
      lsRemove(LS.PENDING);
      lsRemove(LS.LASTRESULT);
      $("pendingBanner").hidden = true;
      $("resultBox").hidden = true;
      showCheckActions(false);
      widgetRenderedFor = null;
      $("loginArea").innerHTML = "";
      renderLoginWidget(
        (lsGet(LS.CONFIG, null) || {}).bot_username || BOT_USERNAME_FALLBACK,
      );
    });

    $("btnMore").addEventListener("click", () => {
      loadParticipants(listOffset);
    });

    if (typeof window !== "undefined") {
      window.addEventListener("online", () => {
        setOfflineBanner(false);
        retryPending();
        refreshCountsAndList();
      });
      window.addEventListener("offline", () => setOfflineBanner(true));
      setInterval(() => {
        if (document.hidden) return;
        retryPending();
      }, RETRY_INTERVAL_MS);
    }
  }

  // ---------- Старт ----------
  async function start() {
    bindEvents();

    const login = lsGet(LS.LOGIN, null);
    if (login && login.id && login.hash) {
      showCheckActions(true);
      restoreLastResult();
    }

    const config = await loadConfig();
    if (!config) {
      renderLoginWidget(BOT_USERNAME_FALLBACK);
    }

    await loadParticipants(0);

    // Если есть сохранённая заявка — пробуем отправить сразу.
    retryPending();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
