import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";

// Public Firebase Web App configuration for OMNI-Flash-1.2.
// These values identify the client app; never put service-account credentials here.
const config = {
  apiKey: "AIzaSyChwC5omwP_j5yiHQtc1L6ige1mYeopxcE",
  authDomain: "omni-1-2-6502c.firebaseapp.com",
  projectId: "omni-1-2-6502c",
  storageBucket: "omni-1-2-6502c.firebasestorage.app",
  messagingSenderId: "755850415858",
  appId: "1:755850415858:web:86402d5f82932599a2ca6b"
};

export const firebaseConfigured = true;
export const firebaseApp = initializeApp(config);
export const auth = getAuth(firebaseApp);
