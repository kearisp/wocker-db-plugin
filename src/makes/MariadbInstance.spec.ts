import {describe, it, expect} from "@jest/globals";
import {MariadbInstance} from "./MariadbInstance";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";


const make = (params: Partial<MariadbInstance.Params> = {}) => {
    return new MariadbInstance({name: "main", provider: DbProvider.MARIADB, ...params});
};

describe("MariadbInstance", () => {
    describe("names that must match the old mariadb plugin", () => {
        it("keeps the container name", () => {
            expect(make().containerName).toBe("mariadb-main.ws");
        });

        it("keeps the default volume name", () => {
            expect(make().defaultVolume).toBe("wocker-mariadb-main");
            expect(make().volume).toBe("wocker-mariadb-main");
        });

        it("prefers the stored volume", () => {
            expect(make({volume: "custom"}).volume).toBe("custom");
            expect(make({volume: "custom"}).defaultVolume).toBe("wocker-mariadb-main");
        });

        describe("of an instance that is named differently from what it owns", () => {
            it("uses the container name and the volume it is given, not the ones of its name", () => {
                const instance = make({
                    name: "maria-main",
                    containerName: "mariadb-main.ws",
                    volume: "wocker-mariadb-main"
                });

                expect(instance.name).toBe("maria-main");
                expect(instance.containerName).toBe("mariadb-main.ws");
                expect(instance.defaultContainerName).toBe("mariadb-maria-main.ws");
                expect(instance.volume).toBe("wocker-mariadb-main");
            });

            it("takes them from the name when it is not given any", () => {
                const instance = make({name: "maria-main"});

                expect(instance.containerName).toBe("mariadb-maria-main.ws");
                expect(instance.volume).toBe("wocker-mariadb-maria-main");
                expect(instance.dataDir).toBe("maria-main");
            });

            it("stores only what it was given", () => {
                expect(make().toObject().containerName).toBeUndefined();
                expect(make().toObject().volume).toBeUndefined();
                expect(make({containerName: "c.ws", volume: "v"}).toObject()).toEqual(expect.objectContaining({
                    containerName: "c.ws",
                    volume: "v"
                }));
            });

            it("can be set and cleared", () => {
                const instance = make();

                instance.containerName = "c.ws";
                instance.volume = "v";

                expect(instance.containerName).toBe("c.ws");
                expect(instance.volume).toBe("v");

                instance.containerName = undefined;
                instance.volume = undefined;

                expect(instance.containerName).toBe("mariadb-main.ws");
                expect(instance.volume).toBe("wocker-mariadb-main");
            });
        });

        describe("data directory", () => {
            it("is the name of the instance", () => {
                expect(make().dataDir).toBe("main");
            });

            it("is the volume setting when it is set: it names what holds the data, a directory for the filesystem", () => {
                expect(make({volume: "old-main"}).dataDir).toBe("old-main");
            });
        });

        describe("pinResources", () => {
            it("writes the volume down, which is the directory of the data for the filesystem storage", () => {
                const instance = make({storage: StorageType.FILESYSTEM});

                instance.pinResources();
                instance.name = "maria-main";

                expect(instance.containerName).toBe("mariadb-main.ws");
                expect(instance.dataDir).toBe("main");
                expect(instance.toObject()).toEqual(expect.objectContaining({
                    name: "maria-main",
                    containerName: "mariadb-main.ws",
                    volume: "main"
                }));
            });

            it("writes the volume down, which is the Docker volume for the volume storage", () => {
                const instance = make({storage: StorageType.VOLUME});

                instance.pinResources();
                instance.name = "maria-main";

                expect(instance.volume).toBe("wocker-mariadb-main");
                expect(instance.toObject().volume).toBe("wocker-mariadb-main");
            });

            it("keeps a directory that was already custom, for the filesystem storage", () => {
                const filesystem = make({storage: StorageType.FILESYSTEM, volume: "custom-dir"});

                filesystem.pinResources();
                filesystem.name = "maria-main";

                expect(filesystem.dataDir).toBe("custom-dir");
            });

            it("keeps a volume that was already custom, for the volume storage", () => {
                const instance = make({storage: StorageType.VOLUME, volume: "custom"});

                instance.pinResources();
                instance.name = "maria-main";

                expect(instance.volume).toBe("custom");
            });
        });

        it("does not store the default volume when it is only read", () => {
            const instance = make();

            expect(instance.volume).toBe("wocker-mariadb-main");
            expect(instance.toObject().volume).toBeUndefined();
        });
    });

    describe("defaults", () => {
        it("falls back to the default image", () => {
            expect(make().image).toBe("mariadb:11.8");
        });

        it("rejects an invalid image", () => {
            expect(() => {
                make().image = "Not A Valid Image";
            }).toThrow("Invalid image");
        });

        it("resets the image", () => {
            const instance = make({image: "mariadb:11"});

            instance.image = undefined;

            expect(instance.image).toBe("mariadb:11.8");
        });

        it("stores a local instance on the filesystem by default", () => {
            expect(make().storage).toBe(StorageType.FILESYSTEM);
        });

        it("has no storage when it is external", () => {
            expect(make({host: "db.example.com"}).storage).toBeUndefined();
        });

        it("uses the password as the root password when there is none", () => {
            expect(make({password: "pw"}).rootPassword).toBe("pw");
            expect(make({password: "pw", rootPassword: "root"}).rootPassword).toBe("root");
        });
    });

    describe("auth", () => {
        it("signs in as root to a local instance", () => {
            expect(make({username: "app", password: "pw", rootPassword: "root"}).auth).toEqual(["-uroot", "-proot"]);
        });

        it("omits the root password when there is none", () => {
            expect(make().auth).toEqual(["-uroot"]);
        });

        it("signs in with the own credentials to an external instance", () => {
            expect(make({host: "db.example.com", username: "app", password: "pw"}).auth).toEqual(["-uapp", "-ppw"]);
        });
    });

    it("round-trips through toObject", () => {
        const params: MariadbInstance.Params = {
            name: "main",
            provider: DbProvider.MARIADB,
            username: "app",
            password: "pw",
            rootPassword: "root",
            passwordHash: "hash",
            storage: StorageType.VOLUME,
            volume: "custom",
            image: "mariadb:11",
            containerPort: 3307,
            env: {A: "1"}
        };

        expect(make(params).toObject()).toEqual(params);
    });
});
