let ws = null;
let currentUser = "";
let currentRoom = "";
let reconnectTimer = null;
let isReconnecting = false;

// Toast instance
let toast = null;

document.addEventListener("DOMContentLoaded", () => {
    // Initialize Bootstrap toast
    const toastEl = document.getElementById('live-toast');
    if (toastEl) {
        toast = new bootstrap.Toast(toastEl, { delay: 3000 });
    }

    // Check if room is specified in URL query params
    const urlParams = new URLSearchParams(window.location.search);
    const roomParam = urlParams.get('room');
    if (roomParam) {
        document.getElementById('room-input').value = roomParam;
        showToast(`Invite link detected! Room auto-filled: ${roomParam}`);
    }

    // Load initial active rooms list
    refreshActiveRooms();
    
    // Auto-refresh active rooms list every 10 seconds while on the join screen
    setInterval(() => {
        const joinView = document.getElementById("join-view");
        if (joinView && !joinView.classList.contains("d-none")) {
            refreshActiveRooms();
        }
    }, 10000);
});

// Show customizable alert toast
function showToast(message) {
    const toastBody = document.getElementById('toast-body');
    if (toastBody && toast) {
        toastBody.textContent = message;
        toast.show();
    }
}

// Format ISO timestamp to beautiful local hours
function formatTimestamp(isoString) {
    try {
        const date = new Date(isoString);
        return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
        return "";
    }
}

// Generate unique avatar color based on username hash
function getAvatarColor(username) {
    let hash = 0;
    for (let i = 0; i < username.length; i++) {
        hash = username.charCodeAt(i) + ((hash << 5) - hash);
    }
    const colors = [
        '#6366f1', // Indigo
        '#8b5cf6', // Violet
        '#3b82f6', // Blue
        '#06b6d4', // Cyan
        '#10b981', // Emerald
        '#f59e0b', // Amber
        '#ec4899', // Pink
        '#f97316'  // Orange
    ];
    return colors[Math.abs(hash) % colors.length];
}

// Generate user initials
function getInitials(name) {
    if (!name) return "?";
    return name.trim().slice(0, 2);
}

// Join room handler
function joinRoom(event) {
    if (event) event.preventDefault();

    const usernameInput = document.getElementById("username-input");
    const roomInput = document.getElementById("room-input");

    currentUser = usernameInput.value.trim();
    currentRoom = roomInput.value.trim();

    if (!currentUser || !currentRoom) {
        showToast("Please fill in both username and room name.");
        return;
    }

    // Switch screens
    document.getElementById("join-view").classList.add("d-none");
    document.getElementById("app-header").classList.add("d-none");
    document.getElementById("app-footer").classList.add("d-none");
    document.getElementById("chat-view").classList.remove("d-none");

    // Update Room text headers
    document.getElementById("current-room-title").textContent = `# ${currentRoom}`;
    document.getElementById("chat-room-header").textContent = `# ${currentRoom}`;
    
    // Connect WebSocket
    connectWebSocket();
}

// Establish WebSocket Connection
function connectWebSocket() {
    if (!currentRoom || !currentUser) {
        console.warn("Cannot connect WebSocket: room or username is empty");
        return;
    }

    if (ws) {
        ws.onclose = null;
        ws.close();
    }

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const host = window.location.host;
    const wsUrl = `${protocol}//${host}/ws/${encodeURIComponent(currentRoom)}/${encodeURIComponent(currentUser)}`;

    document.getElementById("chat-member-status").textContent = "Connecting to server...";
    
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
        isReconnecting = false;
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        document.getElementById("chat-member-status").textContent = "Connected online";
        showToast(`Connected to room: ${currentRoom}`);
    };

    ws.onmessage = (event) => {
        try {
            const data = JSON.parse(event.data);
            handleIncomingMessage(data);
        } catch (e) {
            console.error("Failed to parse websocket message: ", e);
        }
    };

    ws.onclose = (event) => {
        document.getElementById("chat-member-status").textContent = "Connection lost. Reconnecting...";
        
        // Render system alert about disconnect
        if (!isReconnecting) {
            renderSystemMessage("Disconnected from room. Attempting to reconnect...");
        }

        // Auto-reconnect after 3 seconds
        isReconnecting = true;
        reconnectTimer = setTimeout(() => {
            connectWebSocket();
        }, 3000);
    };

    ws.onerror = (err) => {
        console.error("WebSocket encountered an error: ", err);
    };
}

// Handle socket incoming payloads
function handleIncomingMessage(payload) {
    if (payload.type === "status") {
        // Set Database connectivity badge
        const badge = document.getElementById("db-status-badge");
        if (payload.supabase_enabled) {
            badge.className = "badge bg-success text-white px-2 py-1 fs-xs";
            badge.innerHTML = '<i class="fa-solid fa-cloud me-1"></i> Supabase Active';
        } else {
            badge.className = "badge bg-warning text-dark px-2 py-1 fs-xs";
            badge.innerHTML = '<i class="fa-solid fa-triangle-exclamation me-1"></i> Local Mode';
        }
    } 
    else if (payload.type === "history") {
        const container = document.getElementById("messages-container");
        container.innerHTML = ""; // Clear loader/previous messages
        
        if (payload.messages && payload.messages.length > 0) {
            renderSystemMessage("--- Message History Loaded ---");
            payload.messages.forEach(msg => {
                renderChatMessage(msg.sender, msg.content, msg.timestamp);
            });
            renderSystemMessage("--- Live Chat ---");
        } else {
            renderSystemMessage("Welcome! This is the beginning of the room history.");
        }
    }
    else if (payload.type === "chat") {
        renderChatMessage(payload.sender, payload.content, payload.timestamp);
    } 
    else if (payload.type === "system") {
        renderSystemMessage(payload.content);
        if (payload.users) {
            updateMembersSidebar(payload.users);
        }
    }
}

// Render normal chat bubble
function renderChatMessage(sender, content, timestamp) {
    const container = document.getElementById("messages-container");
    const isSelf = sender === currentUser;
    
    const wrapper = document.createElement("div");
    wrapper.className = `msg-wrapper ${isSelf ? 'msg-self' : 'msg-other'}`;

    const formattedTime = formatTimestamp(timestamp);
    const color = getAvatarColor(sender);
    const initials = getInitials(sender);

    if (isSelf) {
        wrapper.innerHTML = `
            <div class="msg-meta">
                <span class="msg-time">${formattedTime}</span>
            </div>
            <div class="msg-bubble">
                ${escapeHTML(content)}
            </div>
        `;
    } else {
        wrapper.innerHTML = `
            <div class="msg-meta">
                <span class="msg-sender">${escapeHTML(sender)}</span>
                <span class="msg-time">${formattedTime}</span>
            </div>
            <div class="d-flex align-items-end gap-2">
                <div class="avatar-circle" style="background-color: ${color}; width: 28px; height: 28px; font-size: 0.7rem;" title="${escapeHTML(sender)}">
                    ${initials}
                </div>
                <div class="msg-bubble">
                    ${escapeHTML(content)}
                </div>
            </div>
        `;
    }

    container.appendChild(wrapper);
    container.scrollTop = container.scrollHeight;
}

// Render system center logging messages
function renderSystemMessage(content) {
    const container = document.getElementById("messages-container");
    const div = document.createElement("div");
    div.className = "msg-system";
    div.textContent = content;
    container.appendChild(div);
    container.scrollTop = container.scrollHeight;
}

// Update members list in Sidebar
function updateMembersSidebar(usersList) {
    const container = document.getElementById("members-list");
    const userCountSpan = document.getElementById("user-count");
    
    container.innerHTML = "";
    userCountSpan.textContent = usersList.length;

    usersList.forEach(user => {
        const color = getAvatarColor(user);
        const initials = getInitials(user);
        
        const item = document.createElement("div");
        item.className = "member-item";
        
        item.innerHTML = `
            <div class="avatar-circle" style="background-color: ${color}">
                ${initials}
            </div>
            <span class="member-name text-truncate text-white-50" title="${escapeHTML(user)}">
                ${escapeHTML(user)} ${user === currentUser ? '<span class="text-white opacity-75 small">(You)</span>' : ''}
            </span>
            <div class="online-dot"></div>
        `;
        container.appendChild(item);
    });
}

// Send chat message
function sendMessage(event) {
    if (event) event.preventDefault();

    const input = document.getElementById("message-input");
    const text = input.value.trim();

    if (!text || !ws || ws.readyState !== WebSocket.OPEN) {
        return;
    }

    const payload = {
        content: text
    };

    ws.send(jsonPayload(payload));
    input.value = "";
    input.focus();
}

// Quick insert emoji helper
function insertEmoji(emoji) {
    const input = document.getElementById("message-input");
    input.value += emoji;
    input.focus();
}

// Leave room connection reset
function leaveRoom() {
    if (ws) {
        ws.onclose = null;
        ws.close();
        ws = null;
    }

    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }

    isReconnecting = false;
    currentUser = "";
    currentRoom = "";

    // Clear messages feed
    document.getElementById("messages-container").innerHTML = "";
    document.getElementById("members-list").innerHTML = "";

    // Toggle views
    document.getElementById("join-view").classList.remove("d-none");
    document.getElementById("app-header").classList.remove("d-none");
    document.getElementById("app-footer").classList.remove("d-none");
    document.getElementById("chat-view").classList.add("d-none");

    // Remove URL room parameter
    window.history.pushState({}, document.title, window.location.pathname);

    // Refresh rooms
    refreshActiveRooms();
}

// Clear message screen UI (local view clear)
function clearFrontendChat() {
    document.getElementById("messages-container").innerHTML = "";
    renderSystemMessage("Local message log cleared.");
}

// Fetch active rooms from FastAPI API
async function refreshActiveRooms() {
    const listContainer = document.getElementById("active-rooms-list");
    const refreshBtn = document.getElementById("refresh-rooms-btn");
    
    // Animate spin on refresh button
    if (refreshBtn) {
        refreshBtn.classList.add("fa-spin");
    }

    try {
        const response = await fetch("/api/rooms");
        if (!response.ok) throw new Error("HTTP error " + response.status);
        
        const rooms = await response.json();
        listContainer.innerHTML = "";

        if (rooms && rooms.length > 0) {
            rooms.forEach(room => {
                const item = document.createElement("div");
                item.className = "list-group-item-room";
                item.onclick = () => selectActiveRoom(room.name);
                
                item.innerHTML = `
                    <div>
                        <i class="fa-regular fa-hashtag text-gradient me-2"></i>
                        <span class="fw-medium">${escapeHTML(room.name)}</span>
                    </div>
                    <span class="badge rounded-pill bg-dark text-white-50 border border-secondary-subtle py-1 px-2.5 small">
                        ${room.user_count} ${room.user_count === 1 ? 'user' : 'users'}
                    </span>
                `;
                listContainer.appendChild(item);
            });
        } else {
            listContainer.innerHTML = `
                <p class="text-muted text-center py-3 m-0 small">No active rooms found. Start one above!</p>
            `;
        }
    } catch (err) {
        console.error("Error loading active rooms:", err);
        listContainer.innerHTML = `
            <p class="text-danger text-center py-3 m-0 small"><i class="fa-solid fa-triangle-exclamation me-1"></i> Failed to load active rooms.</p>
        `;
    } finally {
        if (refreshBtn) {
            setTimeout(() => {
                refreshBtn.classList.remove("fa-spin");
            }, 600);
        }
    }
}

// Prefill room input on click
function selectActiveRoom(roomName) {
    document.getElementById("room-input").value = roomName;
    document.getElementById("username-input").focus();
    showToast(`Selected room: ${roomName}`);
}

// Copy URL invite code link
function copyInviteLink() {
    if (!currentRoom) return;
    
    const inviteUrl = `${window.location.origin}?room=${encodeURIComponent(currentRoom)}`;
    
    navigator.clipboard.writeText(inviteUrl).then(() => {
        showToast("Invite link copied to clipboard!");
    }).catch(err => {
        console.error("Failed to copy invite url:", err);
        showToast("Failed to copy link. Please copy URL manually.");
    });
}

// Mobile sidebar helper
function toggleSidebar(open) {
    const sidebar = document.getElementById("chat-sidebar");
    if (sidebar) {
        if (open) {
            sidebar.classList.add("sidebar-open");
        } else {
            sidebar.classList.remove("sidebar-open");
        }
    }
}

// Safe escape HTML inputs
function escapeHTML(str) {
    if (!str) return "";
    return str.replace(/[&<>'"]/g, 
        tag => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            "'": '&#39;',
            '"': '&quot;'
        }[tag] || tag)
    );
}

// Stringify JSON utility
function jsonPayload(obj) {
    return JSON.stringify(obj);
}
