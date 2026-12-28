# Last point times in the Metrics catalog

Leave the catalog idle between polls while all its relative times stay the same.
Use one Effect clock for the list. Wake when the first label can change and
group staggered changes within the existing one-second precision. A future
point stays “just now” until a second after its timestamp.

Use the current rows after every refresh or route change, including the last
answer after a failed request. Skip clock updates in a hidden tab and catch up
on return. Leave polling, charts and row layout alone.

Check the time boundaries and count clock updates with TestClock. Compare
renderer CPU, task time, requests and screenshots on 24 and 500 rows in
production Chromium, including offline use and reconnecting with new data.
