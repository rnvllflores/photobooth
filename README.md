# Photobooth

Takes four photos with a countdown and makes a 2×6 inch strip. One page, two ways to use it.

## On phones

Open https://rnvllflores.github.io/photobooth/ on any phone, take photos, and save or share the strip.
Photos stay on the phone. Every push to `main` that changes `public` updates the page.

Set the text and strip color in the link:

    https://rnvllflores.github.io/photobooth/?event=Sam%20%26%20Alex&color=pink

Colors: white, black, blue, pink, yellow.

## On the laptop

Double-click `Start Photobooth.command`, or run `node server.js` and open http://localhost:4321.
Space, Enter or a presentation clicker starts the countdown. Photos are saved in `photos`.
Printing is off. To turn it on, choose a printer under Settings → Printing. It puts two strips on one 4×6 sheet.

### Sony RX100 over USB

Tested with an RX100 M7.

1. Install gphoto2: `brew install gphoto2`
2. On the camera: turn Ctrl w/ Smartphone off (Network tab), then set USB Connection to PC Remote
   (Setup tab) and the file format to JPEG.
3. Connect it and start the booth. It picks the Sony by itself; you can change this in Settings.
4. Focus once on someone standing where guests will stand, then leave the camera on manual focus.
   In testing, autofocus sometimes hung in a dim room. The booth recovers, but the photo takes about
   10 seconds longer.
5. Set a shutter speed of about 1/125 so people aren't blurred, and add light if photos are dark.

Keep the booth open in one tab only.

gphoto2 2.5 lists these models for remote capture: M4, M5, M5A, M6, M7. The M5 is listed without
live preview, so choose the laptop camera under "Preview from". The original RX100, M2 and M3 are
listed for file transfer only.

macOS holds on to any connected camera through a background process called `ptpcamerad`. The booth
stops that process right before each connection. macOS restarts it by itself.

### Fujifilm X-T100, or an older RX100

gphoto2 does not list the X-T100. Connect the camera's HDMI output to a USB capture card. The card
shows up as a normal camera in Settings. Turn off the on-screen info in the camera's menu if it can.
