# GSM radio planner

INSAT, RT5 · Network Planning and Optimisation

Ali Dridi, Aymen Chahed, Ghaith Gtari and Rayenne Abid

The planner calculates a link budget, places hexagonal cells and assigns a channel list to each cell. It compares interference and traffic limits for different cluster sizes. The web interface runs on the local machine.

## Run

In a Python 3.12 environment, run the following from the project directory.

~~~sh
python -m pip install -r requirements.txt
python front_end.py
~~~

Open [the local interface](http://127.0.0.1:8000) if the browser does not open automatically. Use **Save** to update `params.json` and **Revert** to reload the saved values. Select a cell to highlight the cells sharing its frequencies and inspect the reuse distance. **Export PNG** downloads the annotated plan and writes a copy to `exports/`.

The calculations and web server use the Python standard library. Matplotlib supplies PNG export. To print the numerical comparison or run the tests separately, use

~~~sh
python back_end.py
python -m unittest discover -s tests -v
~~~

## Reference configuration

The uplink sets the transmit power at 23 dBm. With a receiver sensitivity of −100 dBm and a combined antenna gain of 2 dB, the maximum path loss is 125 dB. At 900 MHz, free-space loss at 1 km is 91.53 dB. A log-distance exponent of 3.5 gives a radius of 9.04 km.

| Cluster size | Radius (km) | Reuse distance (km) | SIR (dB) | Channels per cell | Subscribers per cell |
|---:|---:|---:|---:|---:|---:|
| 3 | 9.04 | 27.12 | 8.92 | 41–42 | 4,247 |
| 7 | 9.04 | 41.43 | 15.36 | 17–18 | 4,247 |
| 9 | 9.04 | 46.98 | 17.27 | 13–14 | 4,247 |

The model uses six equal first-tier interferers and a reuse distance of R√(3N). N = 9 is the smallest valid cluster that meets the 17 dB threshold. Both contiguous and interleaved allocation distribute all 124 channels, assigning one extra channel to each of the first Nf mod N groups.

![Seven-by-seven frequency plan for a nine-cell cluster](examples/plan-N9.png)

Compare the [N = 7 plan](examples/plan-N7.png) with the [N = 9 plan](examples/plan-N9.png). The [N = 7](examples/channels-N7.csv) and [N = 9](examples/channels-N9.csv) tables list all 49 cells and their channels.

## Capacity limits

At 20 subscribers per km² and 10% simultaneous activity, each coverage-sized cell has about 425 active subscribers. Even a cluster that meets the interference criterion has too few channels. With one active user per channel and 13 channels available in the smallest N = 9 group, the simplified model gives 154 single-cell sites for 1,000 km², compared with five for coverage alone.

The site count depends on the definition of a traffic channel. A GSM deployment also requires timeslot allocation, signalling overhead and a blocking target. Field measurements would determine whether the assumed path-loss exponent is appropriate.

## Source

Based on [Ghaith Gtari's original implementation for the group](https://github.com/GGh41th/projet-python). This repository contains the calculation engine, web interface, tests and reproducible examples.
