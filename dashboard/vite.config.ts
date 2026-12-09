import {defineConfig} from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
export default defineConfig({base:"./",plugins:[react(),tailwind()],server:{proxy:{"/api":"http://127.0.0.1:8000","/health":"http://127.0.0.1:8000"}}});
