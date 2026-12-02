# Serwer pomiaru dachów: roofer (3DBAG, GPLv3) budowany ze źródeł + API w Pythonie
FROM ubuntu:24.04 AS build
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential cmake ninja-build git ca-certificates \
    libgdal-dev libgeos-dev libproj-dev libeigen3-dev libfmt-dev libspdlog-dev nlohmann-json3-dev \
    libboost-dev libgmp-dev libmpfr-dev && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git clone --depth 1 --branch v6.1.1 https://github.com/CGAL/cgal.git cgal \
 && git clone --depth 1 https://github.com/LAStools/LAStools.git \
 && git clone --depth 1 https://github.com/3DBAG/roofer.git
RUN cmake -S LAStools -B las-build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/usr/local \
 && ninja -C las-build LASlib && ninja -C las-build install
RUN cmake -S roofer -B roofer/build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCGAL_DIR=/src/cgal \
      -Dlaslib_DIR=/usr/local/lib/cmake/LASlib -DRF_BUILD_APPS=ON \
 && ninja -C roofer/build -j2 && cp roofer/build/apps/roofer-app/roofer /usr/local/bin/roofer

FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive PIP_BREAK_SYSTEM_PACKAGES=1
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip ca-certificates libgdal34t64 libgeos-c1t64 libproj25 libfmt9 libgmp10 libmpfr6 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /usr/local/bin/roofer /usr/local/bin/roofer
ARG WERSJA=2026-12-01-0540
RUN echo "wersja $WERSJA"
COPY requirements.txt /app/requirements.txt
RUN pip3 install --no-cache-dir -r /app/requirements.txt scipy==1.14.1
COPY server.py /app/server.py
WORKDIR /app
ENV CACHE=/data/cache
EXPOSE 8000
CMD ["python3", "-m", "uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8000"]
