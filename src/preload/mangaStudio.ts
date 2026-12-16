import { contextBridge, ipcRenderer } from 'electron';
import { STUDIO_READY_CHANNEL, STUDIO_REPLY_CHANNEL, STUDIO_TASK_CHANNEL, type MangaStudioBridge, type StudioTask } from '@shared/mangaStudio';

const bridge: MangaStudioBridge = {
    ready: () => {
        ipcRenderer.send(STUDIO_READY_CHANNEL);
    },
    reply: (reply) => {
        ipcRenderer.send(STUDIO_REPLY_CHANNEL, reply);
    },
    onTask: (listener) => {
        ipcRenderer.on(STUDIO_TASK_CHANNEL, (_event, task: StudioTask) => {
            listener(task);
        });
    }
};

contextBridge.exposeInMainWorld('mangaStudio', bridge);
