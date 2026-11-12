/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        border: "#1e293b",
        background: "#090d16",
        surface: "#0f172a",
        panel: "#131c31",
        accent: "#0ea5e9",
      },
    },
  },
  plugins: [],
};

