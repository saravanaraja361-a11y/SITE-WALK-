M&S Multi-Market PLP Validator - Quick Start Guide
==================================================

ONE-TIME SETUP (First time only):
1. Make sure Google Chrome is installed.
2. Install Node.js (v22 or v24 LTS) from: https://nodejs.org/
3. (Optional - for AI visual checks) Open ".env" in Notepad and paste your
   Gemini or OpenAI API key next to OPENAI_API_KEY=.

HOW TO RUN:
1. Double-click "Start_MS_Validator.bat".
   (On the very first run, it will automatically install dependencies.)
2. When asked, type the number for the country you want to check:
     1 = France (FR)
     2 = Greece (GR)
     3 = UK
     4 = All countries
   and press Enter.
3. Wait for it to finish. The "reports" folder will open automatically.
4. Open the consolidated ".html" or ".xlsx" report inside the latest folder!

HOW TO ADD A NEW COUNTRY LATER:
- Open "countries.json" in Notepad and add a line like:
  "DE": "https://www.marksandspencer.com/en-de/"
