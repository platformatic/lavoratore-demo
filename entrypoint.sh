#!/bin/sh
# Starts the Watt instance. The address other pods use to reach this one is the pod IP, unless desk or the user set it.
set -e

if [ -z "$PLT_POD_IP" ]; then
  PLT_POD_IP="$(hostname -i | awk '{ print $1 }')"
  export PLT_POD_IP
fi

exec watt-extra start
