from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles
from fastapi.responses import HTMLResponse
from fastapi.middleware.cors import CORSMiddleware
from typing import Dict, List
import json
import datetime
import os
import logging
from dotenv import load_dotenv

# Load env variables
load_dotenv()

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("room_chat")

app = FastAPI(title="Room Chat with Supabase")

# Enable CORS for production requests
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

SUPABASE_URL = os.getenv("SUPABASE_URL")
if SUPABASE_URL:
    SUPABASE_URL = SUPABASE_URL.strip().rstrip("/")
    if SUPABASE_URL.endswith("/rest/v1"):
        SUPABASE_URL = SUPABASE_URL[:-8].rstrip("/")

SUPABASE_KEY = os.getenv("SUPABASE_KEY")

supabase_client = None
if SUPABASE_URL and SUPABASE_KEY:
    try:
        from supabase import create_client
        supabase_client = create_client(SUPABASE_URL, SUPABASE_KEY)
        logger.info("Supabase client initialized successfully!")
    except Exception as e:
        logger.error(f"Failed to initialize Supabase client: {e}", exc_info=True)
else:
    logger.warning("Supabase credentials not configured. Running in memory-only mode.")


class ConnectionManager:
    def __init__(self):
        # Maps room_name -> list of WebSocket connections
        self.active_connections: Dict[str, List[WebSocket]] = {}
        # Maps room_name -> dict of websocket -> username
        self.room_members: Dict[str, Dict[WebSocket, str]] = {}

    async def connect(self, websocket: WebSocket, room_name: str, username: str):
        await websocket.accept()
        if room_name not in self.active_connections:
            self.active_connections[room_name] = []
            self.room_members[room_name] = {}
        
        self.active_connections[room_name].append(websocket)
        self.room_members[room_name][websocket] = username

        # 1. Send connection configuration status (informs frontend if Supabase is connected)
        status_msg = {
            "type": "status",
            "supabase_enabled": supabase_client is not None,
            "username": username,
            "room": room_name
        }
        await websocket.send_text(json.dumps(status_msg))

        # 2. Fetch and send message history if Supabase is configured
        if supabase_client:
            try:
                # Get the last 50 messages, ordered by created_at desc, then reversed
                response = supabase_client.table("chat_messages") \
                    .select("*") \
                    .eq("room_name", room_name) \
                    .order("created_at", desc=True) \
                    .limit(50) \
                    .execute()
                
                history = response.data or []
                history.reverse()
                
                history_msg = {
                    "type": "history",
                    "messages": [
                        {
                            "sender": msg["sender"],
                            "content": msg["content"],
                            "timestamp": msg["created_at"]
                        }
                        for msg in history
                    ]
                }
                await websocket.send_text(json.dumps(history_msg))
            except Exception as e:
                logger.error(f"Error fetching history from Supabase: {e}", exc_info=True)
                
        # 3. Broadcast system join event
        await self.broadcast_system(room_name, f"{username} joined the chat.", action="join")

    async def disconnect(self, websocket: WebSocket, room_name: str):
        if room_name in self.active_connections and websocket in self.active_connections[room_name]:
            username = self.room_members[room_name].get(websocket, "Unknown User")
            self.active_connections[room_name].remove(websocket)
            self.room_members[room_name].pop(websocket, None)
            
            if not self.active_connections[room_name]:
                del self.active_connections[room_name]
                del self.room_members[room_name]
            else:
                await self.broadcast_system(room_name, f"{username} left the chat.", action="leave")

    def get_room_users(self, room_name: str) -> List[str]:
        if room_name in self.room_members:
            return list(self.room_members[room_name].values())
        return []

    async def broadcast_chat(self, room_name: str, sender: str, content: str):
        utc_now = datetime.datetime.now(datetime.timezone.utc).isoformat()
        
        # 1. Save to Supabase if configured
        if supabase_client:
            try:
                supabase_client.table("chat_messages").insert({
                    "room_name": room_name,
                    "sender": sender,
                    "content": content
                }).execute()
            except Exception as e:
                logger.error(f"Error saving message to Supabase: {e}", exc_info=True)

        # 2. Broadcast message to all active room connections
        message = {
            "type": "chat",
            "sender": sender,
            "content": content,
            "timestamp": utc_now
        }
        await self.broadcast(room_name, message)

    async def broadcast_system(self, room_name: str, content: str, action: str):
        utc_now = datetime.datetime.now(datetime.timezone.utc).isoformat()
        message = {
            "type": "system",
            "content": content,
            "timestamp": utc_now,
            "action": action,
            "users": self.get_room_users(room_name)
        }
        await self.broadcast(room_name, message)

    async def broadcast(self, room_name: str, message: dict):
        if room_name in self.active_connections:
            for connection in list(self.active_connections[room_name]):
                try:
                    await connection.send_text(json.dumps(message))
                except Exception:
                    # Broken connection will be cleaned up in WebSocketDisconnect block
                    pass


manager = ConnectionManager()


@app.get("/api/rooms")
async def get_active_rooms():
    # Return active rooms with user counts
    rooms_data = [
        {
            "name": room,
            "user_count": len(connections)
        }
        for room, connections in manager.active_connections.items()
    ]
    return rooms_data


@app.websocket("/ws/{room_name}/{username}")
async def websocket_endpoint(websocket: WebSocket, room_name: str, username: str):
    await manager.connect(websocket, room_name, username)
    try:
        while True:
            data = await websocket.receive_text()
            try:
                payload = json.loads(data)
                content = payload.get("content", "").strip()
                if content:
                    await manager.broadcast_chat(room_name, username, content)
            except json.JSONDecodeError:
                # Handle raw text message if sent
                content = data.strip()
                if content:
                    await manager.broadcast_chat(room_name, username, content)
    except WebSocketDisconnect:
        await manager.disconnect(websocket, room_name)
    except Exception as e:
        logger.error(f"WebSocket error: {e}", exc_info=True)
        await manager.disconnect(websocket, room_name)


@app.websocket("/{fallback_path:path}")
async def websocket_fallback(websocket: WebSocket, fallback_path: str):
    try:
        await websocket.close(code=1008)
    except Exception:
        pass


# Mount static directory
static_dir = os.path.join(os.path.dirname(__file__), "static")
os.makedirs(static_dir, exist_ok=True)
app.mount("/", StaticFiles(directory=static_dir, html=True), name="static")


if __name__ == "__main__":
    import uvicorn
    # Render overrides PORT environment variable, locally defaults to 8000
    port = int(os.getenv("PORT", 8000))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=True)
