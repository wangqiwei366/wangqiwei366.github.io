(function () {
  "use strict";

  var SESSION_KEY = "kimi-comment-session-v2";

  function readSession() {
    try {
      window.localStorage.removeItem("kimi-comment-session-v1");
      var value = JSON.parse(window.localStorage.getItem(SESSION_KEY) || "null");
      if (value && typeof value.token === "string" && value.token && value.user && /^[1-9][0-9]{5}$/.test(String(value.user.id || ""))) return value;
      window.localStorage.removeItem(SESSION_KEY);
    } catch (error) {
      // Ignore malformed local state and start signed out.
    }
    return null;
  }

  function saveSession(session) {
    // Storage can be unavailable in private browsing or when the origin has
    // reached its quota. A failed persistence attempt must not break the
    // current page session or leave the account form half-updated.
    try {
      if (!session) {
        window.localStorage.removeItem(SESSION_KEY);
        return;
      }
      window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch (error) {
      // Keep the in-memory session for this page view.
    }
  }

  function createElement(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function formatDate(value) {
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return "刚刚";
    try {
      return new Intl.DateTimeFormat("zh-CN", {
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }).format(date);
    } catch (error) {
      return date.toLocaleString();
    }
  }

  function init(root) {
    if (root.dataset.commentsReady === "true") return;
    root.dataset.commentsReady = "true";

    var apiBase = (root.dataset.apiBase || "").replace(/\/+$/, "");
    var articleId = root.dataset.articleId || window.location.pathname;
    var elements = {
      count: root.querySelector("[data-comments-count]"),
      status: root.querySelector("[data-comments-status]"),
      list: root.querySelector("[data-comments-list]"),
      issue: root.querySelector("[data-comments-issue]"),
      listError: root.querySelector("[data-comments-error]"),
      retry: root.querySelector("[data-comments-retry]"),
      auth: root.querySelector("[data-comments-auth]"),
      user: root.querySelector("[data-comments-user]"),
      nickname: root.querySelector("[data-user-nickname]"),
      userId: root.querySelector("[data-user-id]"),
      logout: root.querySelector("[data-logout]"),
      message: root.querySelector("[data-auth-message]"),
      commentForm: root.querySelector("[data-comment-form]"),
    };
    var session = readSession();
    var comments = [];
    var receivedComments = false;
    var loadingComments = false;
    var validatingToken = "";
    var mutation = 0;
    var deleting = false;
    var rendered = "";

    function isOwn(comment) { return Boolean(session && session.user && String(comment.userId) === String(session.user.id)); }

    function confirmDelete(comment) {
      if (deleting || !isOwn(comment) || root.querySelector("dialog")) return;
      var dialog = createElement("dialog", "comments-delete-dialog");
      dialog.appendChild(createElement("h3", "", "删除这条评论？"));
      dialog.appendChild(createElement("p", "", "删除后会同步到网站和所有客户端，无法撤销。"));
      var actions = createElement("div", "comments-delete-actions");
      var cancel = createElement("button", "comments-button comments-button-secondary", "取消");
      var remove = createElement("button", "comments-button", "删除评论");
      cancel.type = remove.type = "button";
      cancel.onclick = function () { dialog.close(); };
      remove.onclick = function () {
        if (!isOwn(comment)) { dialog.close(); return; }
        deleting = true; mutation += 1; dialog.close();
        api("/comments", { method: "DELETE", body: JSON.stringify({ id: comment.id }) }, session.token)
          .then(function () {
            comments = comments.filter(function (item) { return item.id !== comment.id; });
            renderComments(); setStatus("评论已删除", "success");
          }).catch(function (error) {
            setStatus(error.message, "error");
            if (error.status === 401) { session = null; saveSession(null); renderAccount(); }
          }).finally(function () { mutation += 1; deleting = false; loadComments(); });
      };
      actions.append(cancel, remove); dialog.appendChild(actions); root.appendChild(dialog);
      dialog.addEventListener("close", function () { dialog.remove(); });
      dialog.showModal(); cancel.focus();
    }

    function bindLongPress(item, comment) {
      var timer, origin;
      function cancel() { clearTimeout(timer); timer = null; }
      item.addEventListener("pointerdown", function (event) {
        if (event.button !== 0 || event.target.closest("button")) return;
        origin = { x: event.clientX, y: event.clientY };
        timer = setTimeout(function () { cancel(); confirmDelete(comment); }, 600);
      });
      item.addEventListener("pointermove", function (event) {
        if (origin && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 12) cancel();
      });
      ["pointerup", "pointercancel", "pointerleave"].forEach(function (name) { item.addEventListener(name, cancel); });
      item.addEventListener("contextmenu", function (event) { event.preventDefault(); cancel(); confirmDelete(comment); });
    }

    function setStatus(message, kind) {
      elements.status.textContent = message || "";
      elements.status.dataset.kind = kind || "";
    }

    function setMessage(message, kind) {
      elements.message.textContent = message || "";
      elements.message.dataset.kind = kind || "";
    }

    async function api(path, options, token) {
      if (!apiBase) throw new Error("评论服务地址尚未配置。");
      options = options || {};
      var headers = { Accept: "application/json" };
      if (options.body) headers["Content-Type"] = "application/json";
      if (token) headers.Authorization = "Bearer " + token;
      var controller = new AbortController();
      var timer = window.setTimeout(function () { controller.abort(); }, 15000);
      var response, text;
      try {
        response = await fetch(apiBase + path, Object.assign({}, options, {
          headers: headers, signal: controller.signal, credentials: "omit",
        }));
        text = await response.text();
      } catch (error) {
        throw new Error(controller.signal.aborted ? "连接评论服务超时，请稍后重试。" : "无法连接评论服务，请检查网络后重试。");
      } finally {
        window.clearTimeout(timer);
      }
      var data;
      try { data = JSON.parse(text); } catch (error) { data = null; }
      if (!response.ok || !data || data.ok !== true) {
        var message = data && typeof data.error === "string" && response.status < 500 ? data.error : "";
        if (!message) message = response.ok ? "评论服务返回的数据无效，请稍后重试。" : "评论服务暂时不可用（HTTP " + response.status + "），请稍后重试。";
        var failure = new Error(message);
        failure.status = response.status;
        throw failure;
      }
      return data;
    }

    function renderComments() {
      if (!receivedComments) return;
      var signature = JSON.stringify(comments) + (session && session.user ? session.user.id : "");
      if (signature === rendered) return;
      rendered = signature;
      elements.list.replaceChildren();
      elements.count.textContent = comments.length ? comments.length + " 条评论" : "暂时没有评论";
      if (!comments.length) {
        elements.list.appendChild(createElement("p", "comments-empty", "还没有评论，来留下第一条吧。"));
        return;
      }
      comments.slice().sort(function (a, b) {
        return Number(isOwn(b)) - Number(isOwn(a)) || String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id));
      }).forEach(function (comment) {
        var item = createElement("article", "comments-item");
        item.dataset.commentId = comment.id;
        var header = createElement("header", "comments-item-header");
        var identity = createElement("div", "comments-item-identity");
        identity.appendChild(createElement("strong", "comments-item-name", comment.nickname || "访客"));
        if (comment.userId) identity.appendChild(createElement("code", "comments-item-id", comment.userId));
        header.appendChild(identity);
        header.appendChild(createElement("time", "comments-item-time", formatDate(comment.createdAt)));
        item.appendChild(header);
        item.appendChild(createElement("p", "comments-item-body", comment.body || ""));
        if (isOwn(comment)) {
          item.classList.add("is-own");
          identity.appendChild(createElement("span", "comments-own-label", "我"));
          var remove = createElement("button", "comments-own-delete", "删除");
          remove.type = "button"; remove.setAttribute("aria-label", "删除自己的评论");
          remove.onclick = function () { confirmDelete(comment); };
          item.appendChild(remove); bindLongPress(item, comment);
        }
        elements.list.appendChild(item);
      });
    }

    function renderAccount() {
      var loggedIn = Boolean(session && session.token && session.user);
      elements.auth.hidden = loggedIn;
      elements.user.hidden = !loggedIn;
      elements.commentForm.hidden = !loggedIn;
      if (loggedIn) {
        elements.nickname.textContent = session.user.nickname || "用户";
        elements.userId.textContent = session.user.id || "";
        setMessage("");
      }
      renderComments();
    }

    function setBusy(form, busy) {
      form.querySelectorAll("button, input, textarea").forEach(function (field) {
        field.disabled = busy;
      });
      form.classList.toggle("is-busy", busy);
      if (form.hasAttribute("data-auth-form")) {
        elements.auth.querySelectorAll("[data-auth-tab]").forEach(function (tab) { tab.disabled = busy; });
      }
    }

    function selectAuthTab(tab) {
      root.querySelectorAll("[data-auth-tab]").forEach(function (button) {
        var active = button.dataset.authTab === tab;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-selected", String(active));
      });
      root.querySelectorAll("[data-auth-form]").forEach(function (form) {
        form.hidden = form.dataset.authForm !== tab;
      });
      setMessage("");
    }

    function loadComments() {
      if (loadingComments || deleting || elements.commentForm.classList.contains("is-busy")) return Promise.resolve();
      var revision = mutation;
      loadingComments = true;
      elements.retry.disabled = true;
      return api("/comments?article=" + encodeURIComponent(articleId))
        .then(function (data) {
          if (revision !== mutation) return;
          if (!Array.isArray(data.comments)) throw new Error("评论列表数据无效，请稍后重试。");
          comments = data.comments;
          receivedComments = true;
          elements.issue.hidden = true;
          renderComments();
        })
        .catch(function (error) {
          if (revision !== mutation) return;
          if (!receivedComments) {
            elements.list.textContent = "";
            elements.count.textContent = "评论未加载";
          }
          if (elements.listError.textContent !== error.message) elements.listError.textContent = error.message;
          elements.issue.hidden = false;
        }).finally(function () { loadingComments = false; elements.retry.disabled = false; });
    }

    function refreshSession() {
      if (!session || !session.token) {
        renderAccount();
        return Promise.resolve();
      }
      var expectedToken = session.token;
      if (validatingToken === expectedToken) return Promise.resolve();
      validatingToken = expectedToken;
      return api("/auth/me", {}, expectedToken).then(function (data) {
        if (!session || session.token !== expectedToken) return;
        if (data.user === null) {
          session = null;
          saveSession(null);
        } else if (data.user && data.user.id === session.user.id) {
          session.user = data.user;
          saveSession(session);
        }
        renderAccount();
      }).catch(function (error) {
        if (!session || session.token !== expectedToken) return;
        if (error.status !== 401) return;
        session = null;
        saveSession(null);
        renderAccount();
      }).finally(function () { if (validatingToken === expectedToken) validatingToken = ""; });
    }

    elements.retry.addEventListener("click", loadComments);
    var loginId = root.querySelector('[data-auth-form="login"] input[name="id"]');
    loginId.addEventListener("input", function () {
      loginId.value = loginId.value.trim().replace(/[０-９]/g, function (digit) {
        return String.fromCharCode(digit.charCodeAt(0) - 0xfee0);
      });
    });

    root.querySelectorAll("[data-auth-tab]").forEach(function (button) {
      button.addEventListener("click", function () { selectAuthTab(button.dataset.authTab); });
    });

    root.querySelector('[data-auth-form="login"]').addEventListener("submit", function (event) {
      event.preventDefault();
      var form = event.currentTarget;
      if (form.classList.contains("is-busy")) return;
      var data = new FormData(form);
      setMessage("");
      setBusy(form, true);
      api("/auth/login", { method: "POST", body: JSON.stringify({ id: data.get("id"), password: data.get("password") }) })
        .then(function (result) {
          if (typeof result.token !== "string" || !result.token || !result.user || !/^[1-9][0-9]{5}$/.test(result.user.id)) {
            throw new Error("登录响应无效，请稍后重试");
          }
          session = { token: result.token, user: result.user };
          saveSession(session);
          form.reset();
          renderAccount();
          setStatus("登录成功", "success");
          loadComments();
        })
        .catch(function (error) { setMessage(error.message, "error"); })
        .finally(function () { setBusy(form, false); });
    });

    root.querySelector('[data-auth-form="register"]').addEventListener("submit", function (event) {
      event.preventDefault();
      var form = event.currentTarget;
      if (form.classList.contains("is-busy")) return;
      var data = new FormData(form);
      var password = String(data.get("password") || "");
      if (password !== String(data.get("passwordConfirm") || "")) {
        setMessage("两次输入的密码不一致", "error");
        return;
      }
      setMessage("");
      setBusy(form, true);
      api("/auth/register", { method: "POST", body: JSON.stringify({ nickname: data.get("nickname"), password: password }) })
        .then(function (result) {
          var id = result.user && result.user.id ? result.user.id : "";
          if (!/^[1-9][0-9]{5}$/.test(id)) throw new Error("注册响应缺少有效用户 ID，请稍后重试。");
          form.reset();
          selectAuthTab("login");
          loginId.value = id;
          root.querySelector('[data-auth-form="login"] input[name="password"]').focus();
          setMessage("注册成功，你的 6 位数字 ID 是 " + id + "，请记好它并使用它登录。", "success");
        })
        .catch(function (error) { setMessage(error.message, "error"); })
        .finally(function () { setBusy(form, false); });
    });

    elements.logout.addEventListener("click", function () {
      var oldSession = session;
      session = null;
      saveSession(null);
      renderAccount();
      setStatus("已退出登录", "success");
      if (oldSession) api("/auth/logout", { method: "POST" }, oldSession.token).catch(function () {});
    });

    elements.commentForm.addEventListener("submit", function (event) {
      event.preventDefault();
      if (!session || !session.token) return renderAccount();
      var form = event.currentTarget;
      if (form.classList.contains("is-busy")) return;
      var body = String(new FormData(form).get("body") || "").trim();
      if (!body) return;
      setBusy(form, true);
      mutation += 1;
      api("/comments", { method: "POST", body: JSON.stringify({ articleId: articleId, body: body }) }, session.token)
        .then(function (result) {
          if (!result.comment || !result.comment.id) throw new Error("未收到发布确认，请先检查评论列表。");
          comments.push(result.comment);
          receivedComments = true;
          renderComments();
          form.reset();
          setStatus("评论已发布", "success");
        })
        .catch(function (error) {
          if (error.status === 401) {
            session = null;
            saveSession(null);
            renderAccount();
          }
          var message = error.message;
          if (!error.status) message += " 发布结果尚未确认，请检查评论列表后再试。";
          setStatus(message, "error");
        })
        .finally(function () { mutation += 1; setBusy(form, false); loadComments(); });
    });

    renderAccount();
    Promise.all([loadComments(), refreshSession()]);
    // Refresh remote comments without rebuilding the composer or losing drafts.
    window.setInterval(function () { if (!document.hidden) Promise.all([loadComments(), refreshSession()]); }, 10000);
    window.addEventListener("storage", function (event) {
      if (event.key === SESSION_KEY) { session = readSession(); renderAccount(); refreshSession(); }
    });
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) Promise.all([loadComments(), refreshSession()]);
    });
  }

  function start() {
    document.querySelectorAll("[data-comments-root]").forEach(init);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}());
